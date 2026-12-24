#!/usr/bin/env node
// Proves that a test can fail. check-specs.js reads how a test is written; this runs it, breaks
// the app underneath it, and rejects a test that stays green.
//
//   1. Healthy app, retries off. The test has to pass and really reach the app: a mocked save
//      proves nothing. This run is skipped when --run has kept one from when the test was written.
//   2. The request that matters is broken in the way that is hardest to notice, and the test has to
//      go red. With --repeat it is broken in every way that fits it, one run for each:
//        a save      answers "saved" while saving nothing; with (once), is also saved twice; with
//                    (with payment), is also kept without its payment, and then with a wrong
//                    amount in it
//        a read      fails, and then answers with other names and numbers
//        a refusal   is accepted after all, whether the app refused it or a mock in the test did
//   3. Healthy app again: a test that fails there too has noticed nothing. This run also shows which
//      values the app makes up. If 2 had guessed those wrong, it is done over, for that test only.
//
// Every run costs as much as the test does. So only tests with something to break take part in 2 and 3, each as
// often as it has ways to be broken, and one that is left waiting on the broken app is stopped after a minute.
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
//   --run                        only run the tests, the way Playwright does, and keep what the app answered.
//                                For whoever writes them: it saves the proof a run of each
//   --check                      only read the contract, and say what is missing from it
//   --request "<METHOD /path>"   without a contract: the request that matters; for GraphQL
//                                "POST /graphql PlaceOrder". What a contract says after it works
//                                here too, such as "POST /api/quote (read-only)". Without either,
//                                the last successful save is assumed, and named.
//   --test-host <host>           this host is a test environment. Without it only this machine is,
//                                because every run saves real records. Repeat it for each host.
//   --repeat <n>                 the thorough way: n healthy runs per test, 2 or more, and every way to
//                                break it. Two always come first, to compare, and one among the broken
//                                ones. Finds tests that fail now and then, which two runs cannot.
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
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseContract, parseRequest, scenarioOf } from "./lib/flow-contract.js";
import { absenceNote, faultsFor, forKeeping, isTestHost, judgeBroken, judgeHealthy, partOf, PATIENCE, repliesTo, sameFault, twinOf } from "./lib/flow-rules.js";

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
const onlyRun = take("--run");
const contractPath = takeValue("--contract");
const requestArg = takeValue("--request");
const repeat = Number(takeValue("--repeat") ?? 1);
/** One way to break each test, instead of all of them. */
const quick = repeat === 1;
const hosts = takeAll("--test-host");
const picked = takeAll("--scenario");

function stop(message) {
  console.error(`verify-flow: ${message}`);
  process.exit(2);
}
if (!Number.isInteger(repeat) || repeat < 1) stop("--repeat must be a whole number, 1 or more");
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

/** @param {string[]} options @param {Record<string, any[]> | null} [plan] the fault for each repeat of each test @param {boolean} [show] for someone to read */
async function playwright(options, plan = null, show = false) {
  const files = { plan: plan && join(work, "plan.json"), out: join(work, "rows.json") };
  if (plan) writeFileSync(files.plan, JSON.stringify(plan));
  rmSync(files.out, { force: true });
  running = spawn(
    process.execPath,
    // The project's reporters stay out of it: a deliberately broken run must not be published. Nor is
    // there anyone to look at a trace, and recording one makes every run slower.
    [cli, "test", ...args, ...options, "--retries=0", "--max-failures=0", `--reporter=${show ? "list," : ""}${PROBE}`, ...(show ? [] : ["--trace=off", `--output=${join(work, "results")}`])],
    {
      stdio: ["ignore", show ? "inherit" : "pipe", show ? "inherit" : "pipe"],
      // Listing only loads files. Old Playwrights never get past that on a Node that came later.
      ...(options.includes("--list") && { timeout: 120_000, killSignal: "SIGKILL" }),
      env: {
        ...process.env,
        PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS: "1", // older Playwrights do not route a worker's requests without it
        VERIFY_FLOW: JSON.stringify({ playwright: entry, hosts, quick, ...files }),
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(PROBE).href}`.trim(),
      },
    },
  );
  let output = "";
  for (const stream of [running.stdout, running.stderr]) stream?.setEncoding("utf8").on("data", (text) => (output = (output + text).slice(-2_000)));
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
const { tests, addresses, snapshots, errors: broken } = await playwright(["--list"]);
if (tests.length === 0) stop(`Playwright found no tests. ${broken.join("\n") || "Check the path and the filters. Projects that others depend on, such as a sign-in, are not judged."}`);
const live = addresses.find((address) => !isTestHost(address, hosts));
if (live) notTestHost(new URL(live).hostname);
if (/^(all|changed)$/.test(snapshots)) stop("this run updates snapshots, and the next step would save pictures of a broken app. Leave --update-snapshots out.");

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
const healthy = new Map();
/** @type {Map<string, any>} */
const verdicts = new Map();
/** @type {Map<string, any[]>} */
const sabotaged = new Map();
/** What the test, or its scenario, says about the request that matters. */
function wantedBy(row) {
  const scenario = scenarios && scenarioOf(row.title, scenarios);
  return scenario ? { ...scenario.request, lasts: scenario.lasts } : wanted;
}

/** Healthy runs from before, by test. Out of git's sight, and only for a day: they hold what the app answered. */
const STORE = join(process.cwd(), "node_modules", ".cache", "playwright-dialect", "healthy-runs.json");
function keptRuns() {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(readFileSync(STORE, "utf8"))).filter(([, row]) => Date.now() - row.kept < 86_400_000));
  } catch {
    return {};
  }
}
/** Keeps the last healthy run of each test, and forgets a test that failed. @param {any[]} rows */
function keep(rows) {
  const kept = keptRuns();
  for (const row of rows) {
    delete kept[row.id];
    if (row.status === "passed" && !row.mustFail) kept[row.id] = { ...forKeeping(row), kept: Date.now() };
  }
  try {
    mkdirSync(dirname(STORE), { recursive: true });
    rmSync(STORE, { force: true }); // or it would keep the rights it had
    writeFileSync(STORE, JSON.stringify(kept), { mode: 0o600 });
  } catch {
    // Nowhere to keep it. The proof then takes a run more.
  }
}

/** Runs tests, and stops when that says nothing about them. */
async function run(options, plan = null, show = false) {
  const { rows, unrun, errors, blocked } = await playwright(options, plan, show);
  if (blocked.length > 0) notTestHost(...blocked);
  const setup = rows.find((r) => !r.broke && /browserType\.|CONNECTION_REFUSED|ECONNREFUSED|NAME_NOT_RESOLVED/.test(r.error));
  if (setup) stop(`the browser or the app is not up, so no test can be judged. ${setup.error}`);
  if (rows.length === 0 || (!plan && unrun > 0)) stop(`${unrun} run(s) never started, so this proves nothing. ${errors.join("\n") || "Something ended the run early."}`);
  return byTest(rows);
}

/** What to do to a test's request, one entry per run. @param {any} found by judgeHealthy @param {any[]} runs @param {any[]} others kept runs of any test */
function planOf({ request, replies }, runs, others) {
  const { key, mode } = wantedBy(runs[0]);
  // How a refused request looks when it succeeds is something only the other tests can show.
  const examples = [...healthy.values(), ...others.map((row) => [row])].map((of) => repliesTo({ key: request.key, nth: 0 }, of));
  const accepted = examples.find((found) => found.length > 1) ?? examples.find((found) => found.length > 0) ?? [];
  return faultsFor(request, mode, quick).map((kind) => {
    const known = (kind === "accept" ? accepted : replies).slice(0, 2);
    return {
      kind,
      key: key ?? request.key,
      nth: request.nth,
      read: request.save === false,
      move: request.move,
      part: partOf(mode),
      limit: Math.max(...runs.map((row) => row.took)) + PATIENCE,
      // It takes two to tell what the app made up. The other kinds let the app answer, so there the broken run is the second.
      runs: known.length === 1 && ["lose", "accept"].includes(kind) ? [known[0], twinOf(known[0])] : known,
    };
  });
}

/** @param {string[]} ids @param {Record<string, any>} kept healthy runs from before, which save running those tests first */
async function prove(ids, kept) {
  const known = ids.filter((id) => kept[id] && judgeHealthy([kept[id]], wantedBy(kept[id])).request);
  for (const id of known) healthy.set(id, [kept[id]]);
  const fresh = ids.filter((id) => !known.includes(id));
  if (fresh.length > 0) {
    const before = quick ? 1 : Math.max(2, repeat - 1); // the last one comes later, among the broken ones
    console.error(`verify-flow: ${before} healthy run(s) of ${fresh.length} test(s)…`);
    const tests = await run([`--repeat-each=${before}`, only(fresh)]);
    for (const id of fresh) if (tests.has(id)) healthy.set(id, tests.get(id));
  }

  /** @type {Record<string, any[]>} */
  const plan = {};
  for (const id of ids.filter((id) => healthy.has(id))) {
    const outcome = judgeHealthy(healthy.get(id), wantedBy(healthy.get(id)[0]));
    verdicts.set(id, outcome);
    if (outcome.request) plan[id] = planOf(outcome, healthy.get(id), Object.values(kept));
  }

  // A test is broken once per fault. The repeat after that finds nothing in the plan, and so a healthy app.
  // Playwright repeats all tests of a run equally often, so those that need as many go together.
  const broken = Object.keys(plan);
  const repeatsOf = (id) => plan[id].length + 1;
  if (broken.length > 0) console.error(`verify-flow: breaking the app under ${broken.length} test(s), ${broken.reduce((sum, id) => sum + repeatsOf(id), 0)} runs in all…`);
  for (const repeats of new Set(broken.map(repeatsOf))) {
    const group = broken.filter((id) => repeatsOf(id) === repeats);
    const tests = await run([`--repeat-each=${repeats}`, only(group)], plan); // may hold a namesake from another file, which belongs to another group
    for (const id of group) sabotaged.set(id, tests.get(id) ?? []);
  }

  const again = quick ? await checkGuesses(plan, known, Object.values(kept)) : [];
  for (const id of Object.keys(plan)) {
    const { request } = verdicts.get(id);
    verdicts.set(id, { ...judgeBroken(request, sabotaged.get(id), wantedBy(healthy.get(id)[0]), quick), request, faults: plan[id].map(({ kind }) => kind) });
  }
  if (again.length > 0) await prove(again, {});
}

/**
 * The healthy run after the broken one is the second real one. It shows whether the first was still of use, and whether
 * the broken run made up the right values. If not, that is done over. Takes out of `plan` what needs no more judging.
 * @returns {Promise<string[]>} the tests whose kept run is of no use any more
 */
async function checkGuesses(plan, known, others) {
  const after = (id) => sabotaged.get(id).find((row) => row.repeat === 1 && row.status === "passed");
  const ids = Object.keys(plan).filter(after);
  for (const id of ids) healthy.set(id, [after(id), healthy.get(id)[0]]);
  const again = [];
  /** @type {Record<string, any[]>} */
  const redo = {};
  for (const id of ids) {
    const outcome = judgeHealthy(healthy.get(id), wantedBy(after(id)));
    if (!outcome.request) {
      if (known.includes(id)) again.push(id);
      verdicts.set(id, outcome);
      delete plan[id];
      continue;
    }
    verdicts.set(id, outcome);
    const right = planOf(outcome, healthy.get(id), others);
    const since = ids.flatMap((other) => repliesTo({ key: outcome.request.key, nth: 0 }, [after(other)]));
    if (!sameFault(plan[id][0], right[0], since)) redo[id] = right;
  }
  const wrong = Object.keys(redo);
  if (wrong.length > 0) {
    console.error(`verify-flow: ${wrong.length} test(s) were broken in a way that does not fit what the app answered since, so once more…`);
    const tests = await run(["--repeat-each=1", only(wrong)], redo);
    for (const id of wrong) sabotaged.set(id, [...(tests.get(id) ?? []), after(id)]);
    Object.assign(plan, redo);
  }
  return again;
}

/** The same id as a run of the test has. Listed, it goes without its project. */
const chosenIds = [...new Set(chosen.map(({ id, project }) => JSON.stringify([project, ...JSON.parse(id).slice(1)])))];
if (onlyRun) {
  if (chosenIds.length === 0) stop("no test has the title of a scenario yet");
  const rows = [...(await run(scenarios ? [only(chosenIds)] : [], null, true)).values()].flat();
  keep(rows);
  process.exit(rows.every((row) => row.ok) ? 0 : 1);
}
if (chosenIds.length > 0) {
  await prove(chosenIds, quick ? keptRuns() : {});
  if (quick) keep([...healthy.values()].map(([row]) => row));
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
