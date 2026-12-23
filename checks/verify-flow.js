#!/usr/bin/env node
// Proves that a test can fail. check-specs.js reads how a test is written; this runs it, breaks
// the app underneath it, and rejects a test that stays green.
//
//   1. Healthy app, several runs, retries off. The test has to pass every time and really reach
//      the app: a mocked save proves nothing.
//   2. The request that matters is broken, and the test has to go red every time:
//        a save      fails, and then answers "saved" while saving nothing; with (once), is also
//                    saved twice; with (with payment), is also kept without its payment,
//                    and then with a wrong amount in it
//        a read      fails, and then answers with other names and numbers
//        a refusal   is accepted after all, whether the app refused it or a mock in the test did
//      One more healthy run goes in among these: a test that fails there too has noticed nothing.
//
// Only tests with something to break take part in 2, because every run costs as much as the test does.
//
// Neither the app nor the tests are edited. Requests are intercepted from outside, by
// lib/flow-probe.js; what counts as proof is in lib/flow-rules.js.
//
// Usage, from the folder that has the project's Playwright:
//   node <kit>/checks/verify-flow.js --contract playwright-flows/checkout.md
//   node <kit>/checks/verify-flow.js tests/checkout.spec.ts
//   node <kit>/checks/verify-flow.js tests/checkout.spec.ts --request "POST /api/orders"
//
//   --contract <file or folder>  run the tests a flow contract asks for, break the request each
//                                scenario names, and reject a scenario that no test covers
//   --scenario "<title>"         only this scenario of the contract, such as one whose test was changed.
//                                Repeat it for each.
//   --check                      only read the contract, and say what is missing from it
//   --request "<METHOD /path>"   without a contract: the request that matters; for GraphQL
//                                "POST /graphql PlaceOrder". What a contract says after it works
//                                here too, such as "POST /api/quote (read-only)". Without either,
//                                the last successful save is assumed, and named.
//   --test-host <host>           this host is a test environment. Without it only this machine is,
//                                because every run saves real records. Repeat it for each host.
//   --repeat <n>                 healthy runs per test, the one among the broken ones included: 3 by
//                                default. Two always come first, because it takes two to compare.
//   --json                       machine-readable
// Everything else (paths, --project, --grep, --config, --workers) goes to `playwright test`. How many
// tests run at once is up to the project's config, or --workers. To divide the work over CI jobs, give each
// its own --contract or --scenario: --shard would deal the healthy and the broken runs out differently.
//
// One browser is enough, and Chromium proves the most. If one Chromium project has every test, only
// that one is used, unless you name others with --project.
//
// Exit 0 = every test accepted, 1 = at least one rejected or missing, 2 = not proven either way.
// A scenario whose contract says there is nothing to break stays "unproven" without failing the run.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseContract, parseRequest, scenarioOf } from "./lib/flow-contract.js";
import { absenceNote, faultsFor, isTestHost, judgeBroken, judgeHealthy, partOf, repliesTo } from "./lib/flow-rules.js";

const PROBE = fileURLToPath(new URL("./lib/flow-probe.js", import.meta.url));

const args = process.argv.slice(2);
/** Takes a flag out of `args`, so whatever is left can go to Playwright untouched. */
const take = (name) => args.includes(name) && args.splice(args.indexOf(name), 1).length > 0;
const takeValue = (name) => {
  const at = args.findIndex((a) => a === name || a.startsWith(`${name}=`));
  if (at === -1) return null;
  return args[at] === name ? (args.splice(at, 2)[1] ?? "") : args.splice(at, 1)[0].slice(name.length + 1);
};
const takeAll = (name) => {
  const values = [];
  for (let value = takeValue(name); value !== null; value = takeValue(name)) values.push(value);
  return values;
};

const asJson = take("--json");
const onlyCheck = take("--check");
const contractPath = takeValue("--contract");
const requestArg = takeValue("--request");
const repeat = Number(takeValue("--repeat") ?? 3);
const hosts = takeAll("--test-host");
const picked = takeAll("--scenario");

function stop(message) {
  console.error(`verify-flow: ${message}`);
  process.exit(2);
}
if (!Number.isInteger(repeat) || repeat < 2) stop("--repeat must be a whole number, 2 or more");
if (args.some((a) => a.startsWith("--shard"))) stop("--shard would deal the healthy and the broken runs out differently. Give each job its own --contract or --scenario instead");
const wanted = requestArg === null ? { key: null, mode: "" } : parseRequest(requestArg);
if (!wanted) stop(`--request needs a method and a path, like "POST /api/orders" (got "${requestArg}")`);
if (contractPath !== null && requestArg !== null) stop("the contract already names the request of every scenario, so leave --request out");
if (contractPath === null && onlyCheck) stop("--check reads a contract, so it needs --contract <file or folder>");
if (contractPath === null && picked.length > 0) stop("--scenario picks from a contract, so it needs --contract <file or folder>");

/** Every scenario in the contract, or in all the contracts of a folder, once they are complete. */
function readContracts(path) {
  let files;
  try {
    files = statSync(path).isDirectory() ? readdirSync(path).filter((name) => /(?<!^readme)\.md$/i.test(name)).map((name) => join(path, name)) : [path];
  } catch {
    return stop(`no such contract: ${path}`);
  }
  if (files.length === 0) stop(`there is no contract (*.md) in ${path}`);
  const contracts = files.map((file) => ({ file, ...parseContract(readFileSync(file, "utf8")) }));
  const problems = contracts.flatMap(({ file, problems }) => problems.map(({ line, message }) => `${file}:${line}  ${message}`));
  if (problems.length > 0) stop(`the contract is not complete yet\n\n${problems.join("\n")}`);
  for (const { file, warnings } of contracts) for (const warning of warnings) console.error(`verify-flow: ${file}: ${warning}`);
  return contracts.flatMap(({ file, scenarios }) => scenarios.map((scenario) => ({ ...scenario, file })));
}
const scenarios = contractPath === null ? null : readContracts(contractPath);
if (onlyCheck) {
  console.log(`verify-flow: ${scenarios.length} scenario(s), complete\n`);
  for (const { file, line, title, fields } of scenarios) console.log(`${file}:${line}  ${title}\n  ${fields.Request}`);
  process.exit(0);
}
/** The ones to judge. The others still say which test belongs to which. */
const asked = picked.length === 0 ? scenarios : picked.map((title) => scenarioOf(title, scenarios) ?? stop(`the contract has no scenario "${title}"`));

/** The project's own Playwright: the kit ships none, and a second copy cannot run its tests. */
function findPlaywright() {
  const require = createRequire(join(process.cwd(), "package.json"));
  for (const [name, entry] of [["@playwright/test", "@playwright/test"], ["playwright", "playwright/test"]]) {
    try {
      return { cli: join(dirname(require.resolve(`${name}/package.json`)), "cli.js"), entry: require.resolve(entry) };
    } catch {
      // Not installed under this name; try the next.
    }
  }
  return stop(`no Playwright found from ${process.cwd()}. Run this in the folder where the project installed it.`);
}

const { cli, entry } = findPlaywright();
const work = mkdtempSync(join(tmpdir(), "verify-flow-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

/** @type {import("node:child_process").ChildProcess} */
let running;
let stopping = false;
// Whoever stops this, such as an agent whose command ran out of time, stops the tests as well.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    stopping = true;
    if (!running || running.exitCode !== null) process.exit(130);
    running.kill("SIGINT"); // the one Playwright takes its browsers and the app down for
    setTimeout(() => running.kill("SIGKILL"), 10_000).unref();
  });
}

/** @param {string[]} options @param {Record<string, any[]> | null} [plan] the fault for each repeat of each test */
async function playwright(options, plan = null) {
  const files = { plan: plan && join(work, "plan.json"), out: join(work, "rows.json") };
  if (plan) writeFileSync(files.plan, JSON.stringify(plan));
  rmSync(files.out, { force: true });
  running = spawn(
    process.execPath,
    // The project's reporters stay out of it: a deliberately broken run must not be published. Nor is
    // there anyone to look at a trace, and recording one makes every run slower.
    [cli, "test", ...args, ...options, "--retries=0", "--max-failures=0", "--trace=off", `--reporter=${PROBE}`, `--output=${join(work, "results")}`],
    {
      stdio: ["ignore", "pipe", "pipe"],
      // Listing only loads files. Old Playwrights never get past that on a Node that came later.
      ...(options.includes("--list") && { timeout: 120_000, killSignal: "SIGKILL" }),
      env: {
        ...process.env,
        PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS: "1", // older Playwrights do not route a worker's requests without it
        VERIFY_FLOW: JSON.stringify({ playwright: entry, hosts, ...files }),
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(PROBE).href}`.trim(),
      },
    },
  );
  let output = "";
  for (const stream of [running.stdout, running.stderr]) stream.setEncoding("utf8").on("data", (text) => (output = (output + text).slice(-2_000)));
  const signal = await new Promise((done) => running.on("close", (_, name) => done(name)));
  if (stopping) process.exit(130);
  try {
    return JSON.parse(readFileSync(files.out, "utf8"));
  } catch {
    if (signal === "SIGKILL") return stop("Playwright could not even list the tests in two minutes. See whether `npx playwright test --list` works by itself; an old Playwright may need an older Node.");
    return stop(`Playwright did not finish.\n${output.trim()}`);
  }
}

/** @param {any[]} rows @returns {Map<string, any[]>} rows per test, in repeat order */
function byTest(rows) {
  const tests = new Map();
  for (const row of rows.sort((a, b) => a.repeat - b.repeat)) tests.set(row.id, [...(tests.get(row.id) ?? []), row]);
  return tests;
}

/**
 * Selects these tests and no others. It replaces a --grep of your own, which has had its say by then.
 * A describe may carry tags, and Playwright puts those between the titles.
 * @param {string[]} ids
 */
const only = (ids) =>
  `--grep=${[...new Set(ids.map((id) => JSON.parse(id).slice(2).map((title) => title.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/\s+/g, "\\s+")).join("\\s.*?")))].map((titles) => `\\s${titles}(\\s@\\S+)*$`).join("|")}`;

const notTestHost = (...names) =>
  stop(`the tests open or save to ${names.join(" and ")}, and every run would save real records there. If that is a test environment, never a live one, say so with ${names.map((name) => `--test-host ${name}`).join(" ")}`);

// First without running anything: which tests are there, and where do they go?
const { tests, addresses, errors: broken } = await playwright(["--list"]);
if (tests.length === 0) stop(`Playwright found no tests. ${broken.join("\n") || "Check the path and the filters. Projects that others depend on, such as a sign-in, are not judged."}`);
const live = addresses.find((address) => !isTestHost(address, hosts));
if (live) notTestHost(new URL(live).hostname);

// One browser proves as much as three, with a third of the runs. Which tests exist is still the project's call.
const main = tests.find((t) => t.browser === "chromium")?.project;
const inMain = new Set(tests.filter((t) => t.project === main).map((t) => t.id));
if (!args.some((a) => a.startsWith("--project")) && tests.some((t) => t.project !== main) && tests.every((t) => inMain.has(t.id))) {
  args.push(`--project=${main}`);
  console.error(`verify-flow: judging in ${main} only, which has every test. Name another with --project.`);
}

const isAsked = ({ title }) => scenarios === null || asked.includes(scenarioOf(title, scenarios));
const chosen = tests.filter(isAsked);
const covered = new Set(scenarios && chosen.map(({ title }) => scenarioOf(title, scenarios)));
/** @type {Map<string, any[]>} */
let healthy = new Map();
/** @type {Map<string, any>} */
const verdicts = new Map();
/** @type {Map<string, any[]>} */
let sabotaged = new Map();
/** What the test, or its scenario, says about the request that matters. */
function wantedBy(row) {
  const scenario = scenarios && scenarioOf(row.title, scenarios);
  return scenario ? { ...scenario.request, lasts: scenario.lasts } : wanted;
}

if (scenarios === null || covered.size > 0) {
  const before = Math.max(2, repeat - 1); // the last one comes later, among the broken ones
  console.error(`verify-flow: ${before} healthy runs of ${new Set(chosen.map(({ id }) => id)).size} test(s)…`);
  const { rows, unrun, errors, snapshots, blocked } = await playwright([`--repeat-each=${before}`, ...(scenarios ? [only(chosen.map(({ id }) => id))] : [])]);
  if (blocked.length > 0) notTestHost(...blocked);
  const setup = rows.find((r) => /browserType\.|CONNECTION_REFUSED|ECONNREFUSED|NAME_NOT_RESOLVED/.test(r.error));
  if (setup) stop(`the browser or the app is not up, so no test can be judged. ${setup.error}`);
  if (rows.length === 0 || unrun > 0) stop(`${unrun} run(s) never started, so this proves nothing. ${errors.join("\n") || "Something ended the run early."}`);
  if (/^(all|changed)$/.test(snapshots)) stop("this run updates snapshots, and the next step would save pictures of a broken app. Leave --update-snapshots out.");
  healthy = byTest(rows.filter(isAsked));

  /** @type {Record<string, any[]>} */
  const plan = {};
  for (const [id, runs] of healthy) {
    const { key, mode } = wantedBy(runs[0]);
    const outcome = judgeHealthy(runs, wantedBy(runs[0]));
    verdicts.set(id, outcome);
    if (!outcome.request) continue;
    const { request, replies } = outcome;
    plan[id] = faultsFor(request, mode).map((kind) => ({
      kind,
      key: key ?? request.key,
      nth: request.nth,
      read: request.save === false,
      move: request.move,
      part: partOf(mode),
      // How a refused request looks when it succeeds is something only the other tests can show.
      runs: (kind === "accept" ? [...healthy.values()].flatMap((others) => repliesTo({ key: request.key, nth: 0 }, others)) : replies).slice(0, 2),
    }));
  }

  if (Object.keys(plan).length > 0) {
    // A test is broken once per fault. Every repeat after that finds nothing in the plan, and so a healthy app.
    const repeats = Math.max(...Object.values(plan).map((faults) => faults.length)) + 1;
    console.error(`verify-flow: breaking the app under ${Object.keys(plan).length} test(s), ${repeats} runs of each…`);
    const { rows } = await playwright([`--repeat-each=${repeats}`, only(Object.keys(plan))], plan);
    sabotaged = byTest(rows);
    for (const id of Object.keys(plan)) {
      const { request } = verdicts.get(id);
      verdicts.set(id, { ...judgeBroken(request, sabotaged.get(id) ?? [], wantedBy(healthy.get(id)[0])), request, faults: plan[id].map(({ kind }) => kind) });
    }
  }
}

// A test that has to fail proves something about its own check, never what a scenario promises.
const kept = new Set([...healthy.values()].filter(([row]) => !row.mustFail).map(([row]) => scenarios && scenarioOf(row.title, scenarios)));
const missing = (asked ?? [])
  .filter((scenario) => !kept.has(scenario))
  .map((scenario) => ({
    file: scenario.file, line: scenario.line, title: scenario.title, project: "", verdict: "missing",
    reason: `No test has this scenario's title in its own${covered.has(scenario) ? ", except one that is marked test.fail()" : ""}.`,
  }));
const results = [...healthy].map(([id, [row]]) => {
  const { verdict, reason, note, request, settled, faults = [] } = verdicts.get(id);
  const notes = [note, verdict === "accepted" && !row.mustFail && absenceNote(row, request)].filter(Boolean);
  // Where it went red says whether it noticed, or only stumbled.
  const red = faults.flatMap((fault, index) => {
    const run = sabotaged.get(id)?.find((r) => r.repeat === index && r.broke && !r.ok);
    return run ? [`${fault}: ${run.failedAt} ${run.error}`] : [];
  });
  const scenario = scenarios && scenarioOf(row.title, scenarios);
  return {
    file: relative(process.cwd(), row.file),
    line: row.line,
    title: row.title,
    project: row.project,
    ...(scenario && { scenario: scenario.title }),
    verdict,
    reason,
    ...(notes.length > 0 && { note: notes.join(" ") }),
    ...(red.length > 0 && { red }),
    ...(settled && { settled }),
    asserts: row.asserts.map(({ at, title }) => `${at} ${title}`),
  };
});
results.push(...missing);
const count = (verdict) => results.filter((r) => r.verdict === verdict).length;
/** Nothing to break, and the contract said so beforehand. */
const agreed = results.filter((r) => r.settled).length;

if (asJson) {
  console.log(JSON.stringify({ accepted: count("accepted"), rejected: count("rejected"), missing: count("missing"), unproven: count("unproven"), results }, null, 2));
} else {
  console.log(`verify-flow: ${count("accepted")} accepted, ${count("rejected")} rejected, ${scenarios ? `${count("missing")} missing, ` : ""}${count("unproven")} unproven\n`);
  for (const r of results) {
    const details = [r.reason, ...(r.red ?? []).map((line) => `  ${line}`), r.note && `Note: ${r.note}`].filter(Boolean);
    console.log(`${r.file}:${r.line}  [${r.verdict}]${r.project ? ` [${r.project}]` : ""} ${r.title}\n  ${details.join("\n  ")}\n`);
  }
}
process.exitCode = count("rejected") + count("missing") > 0 ? 1 : count("unproven") > agreed ? 2 : 0; // not exit(): a long report has to leave the pipe first
