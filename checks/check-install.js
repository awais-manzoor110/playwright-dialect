#!/usr/bin/env node
// Installs the kit into throwaway projects, then runs what it left behind the way Claude Code, CI
// and a teammate would: as separate processes, from a subfolder, in a path with a space in it.
// The rules and the detector have checks of their own. This one asks whether they get to run at
// all, because a hook or a workflow that never runs looks exactly like one that finds nothing.
//
// Usage: node checks/check-install.js   (needs git)
// Exit 0 = everything ran and judged correctly, 1 = something would have gone unnoticed.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
const problems = [];
const sandbox = mkdtempSync(join(tmpdir(), "playwright dialect install-"));
process.on("exit", () => rmSync(sandbox, { recursive: true, force: true }));

/** A home of its own, so this never touches the real ~/.claude or reads anyone's git settings. */
const env = { ...process.env, HOME: sandbox, USERPROFILE: sandbox };
for (const name of ["CODEX_HOME", "COPILOT_HOME"]) delete env[name];
function run(command, args, cwd, input = "") {
  const { status, stdout, stderr, error } = spawnSync(command, args, { cwd, input, encoding: "utf8", env });
  return { status, stdout: stdout ?? "", stderr: stderr || (error?.message ?? "") };
}
const node = (script, args, cwd, input) => run(process.execPath, [script, ...args], cwd, input);

/** @param {string} what @param {ReturnType<typeof run>} result @param {number} status @param {RegExp} [says] */
function expect(what, result, status, says = /(?:)/) {
  const output = `${result.stdout}${result.stderr}`;
  if (result.status !== status) problems.push(`${what}: expected exit ${status}, got ${result.status}. ${output.trim().slice(0, 300)}`);
  else if (!says.test(output)) problems.push(`${what}: the output does not mention ${says}. ${output.trim().slice(0, 300)}`);
}
/** @param {string} what @param {boolean} holds */
const check = (what, holds) => holds || problems.push(what);

/** @param {string} root @param {Record<string, string>} files */
function write(root, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content, "utf8");
  }
}
const contents = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
/** @param {string} root @param {string} message */
function commit(root, message) {
  run("git", ["add", "-A"], root);
  return run("git", ["-c", "user.name=kit", "-c", "user.email=kit@example.invalid", "commit", "-qm", message], root);
}
/** Run a wired hook as Claude Code does: no shell, one placeholder, and wherever `cd` led. */
function hook(root, settings, event, tool, input, more = {}) {
  const wired = JSON.parse(contents(join(root, settings)) || "{}").hooks?.[event]?.[0].hooks[0];
  if (!wired) return { status: null, stdout: "", stderr: `nothing is wired to ${event} in ${settings}` };
  const args = (wired.args ?? []).map((arg) => arg.replace("${CLAUDE_PROJECT_DIR}", () => root));
  const cwd = join(root, "tests");
  return run(wired.command, args, cwd, JSON.stringify({ hook_event_name: event, tool_name: tool, tool_input: input, cwd, ...more }));
}

const WAIT = "  await page.waitForTimeout(1000);\n";
const SPEC = `import { test } from "@playwright/test";
import OrdersPage from "../pages/ordersPage.js";
test("shows the orders", async ({ page }) => {
${WAIT}${WAIT}  await new OrdersPage(page).expectOrders();
});
`;
const PAGE_OBJECT = `import { expect } from "@playwright/test";
export default class OrdersPage {
  constructor(page) { this.page = page; }
  async expectOrders() { await expect(this.page.locator("#orders")).toBeVisible(); }
}
`;
const PROJECT = {
  "package.json": '{ "type": "module" }\n',
  "playwright.config.js": 'export default { testDir: "./tests", webServer: { command: "npm start" } };\n',
  "tests/orders.spec.js": SPEC,
  "pages/ordersPage.js": PAGE_OBJECT,
};

// ---- 1. team mode: a suite that already breaks a rule, twice ------------------------------
{
  const root = join(sandbox, "team");
  const spec = join(root, "tests", "orders.spec.js");
  const settings = ".claude/settings.json";
  write(root, { ...PROJECT, "AGENTS.md": "# Ours\n\nTabs, never spaces.\n" });
  run("git", ["init", "-q"], root);
  expect("git (needed for this check)", commit(root, "before the kit"), 0);
  expect("init.js --team", node(join(KIT, "init.js"), [root, "--team", "--yes"], sandbox), 0);
  commit(root, "the kit");

  node(join(KIT, "init.js"), [root, "--team", "--yes"], sandbox);
  const { stdout: changed } = run("git", ["status", "--porcelain"], root);
  check(`a second run changed ${changed.trim()}`, changed === "");

  const told = contents(join(root, "AGENTS.md"));
  check("AGENTS.md lost what the project had in it", told.startsWith("# Ours\n\nTabs, never spaces.\n"));
  const named = [...told.matchAll(/`(?:node )?(\.[\w/.-]+)/g)].map((m) => m[1]);
  check("AGENTS.md does not tell other agents where the skills are", named.length >= 5);
  for (const path of named) check(`AGENTS.md points at ${path}, which is not there`, existsSync(join(root, path)));

  const edit = (from, to) => hook(root, settings, "PreToolUse", "Edit", { file_path: spec, old_string: from, new_string: to });
  expect("hook, an edit that removes one of two old violations", edit(WAIT + WAIT, WAIT), 0);
  expect("hook, an edit that adds a third", edit(WAIT + WAIT, WAIT + WAIT + WAIT), 2, /no-hard-wait/);

  for (const command of ["git commit -m x", "git add -A && git commit -m x", 'git -C "a b" -c user.name="x y" push origin main', "git --no-pager commit", "git \\\n  push", "gh pr create --fill"]) {
    expect(`hook, before ${command}`, hook(root, settings, "PreToolUse", "Bash", { command }), 0, /"permissionDecision":"ask"/);
  }
  for (const command of ["git status", "git log --grep commit", "git stash push", "git commit-graph verify", "npx playwright test"]) {
    check(`the hook asks before ${command}`, hook(root, settings, "PreToolUse", "Bash", { command }).stdout === "");
  }

  const asked = (prompt) => hook(root, settings, "UserPromptSubmit", "", {}, { prompt });
  for (const prompt of ["write test for this issue", "/prove-flow guest checkout", "cover it with Playwright"]) {
    expect(`hook, on "${prompt}"`, asked(prompt), 0, /"hookEventName":"UserPromptSubmit","additionalContext":"[^"]*least that proves/);
  }
  for (const prompt of ["rename this variable", "what is the latest version?"]) check(`the hook has something to say on "${prompt}"`, asked(prompt).stdout === "");

  // The CI command, exactly as the workflow runs it.
  const workflow = contents(join(root, ".github/workflows/e2e-authoring-rules.yml"));
  const [, command = ""] = /- name: .*\n\s+run: node (.+)/.exec(workflow) ?? [];
  const inCi = () => run(process.execPath, command.split(" "), root);
  check("the workflow is limited to some paths, so a change elsewhere would skip it", !/^\s+paths:/m.test(workflow));
  expect("CI, on a change that adds nothing", inCi(), 0, /1 page object\(s\) checked/);

  write(root, { "pages/ordersPage.js": PAGE_OBJECT.replace("await expect", "await this.page.waitForTimeout(500); await expect") });
  for (const event of ["PostToolUse", "PostToolUseFailure"]) {
    const told = hook(root, settings, event, "Bash", { command: "node generate.js" });
    expect(`${event} hook, after a command wrote a violation`, told, 2, /ordersPage\.js:4 \[no-hard-wait\]/);
    check(`${event} hook: reported a file that the command left alone`, !told.stderr.includes("orders.spec.js"));
  }
  commit(root, "only a page object changed");
  expect("CI, on a page object that adds a violation", inCi(), 1, /no-hard-wait/);
  check("no workflow runs the tests, although the config can start the app", /npx playwright test/.test(contents(join(root, ".github/workflows/e2e-tests.yml"))));

  // A teammate has the copied tools and nothing else.
  const tools = join(root, ".playwright-dialect", "checks");
  expect("the copied detector", node(join(tools, "detect-conventions.js"), [".", "--print"], root), 0, /1 page-object file/);
  expect("the copied generator", node(join(tools, "scaffold.js"), [".", "Invoices"], root), 0, /class InvoicesPage/);
  check("the skills or agents were not copied", ["skills/prove-flow/SKILL.md", "agents/playwright-dialect/flow-planner.md", "agents/playwright-dialect/flow-verifier.md"].every((path) => existsSync(join(root, ".claude", path))));
  cpSync(join(KIT, "examples/flow/playwright-flows"), join(root, "playwright-flows"), { recursive: true });
  expect("the copied verifier, on a contract", node(join(tools, "verify-flow.js"), ["--contract", "playwright-flows", "--check"], root), 0, /13 scenario\(s\), complete/);
  expect("the copied verifier, on the bare template", node(join(tools, "verify-flow.js"), ["--contract", "../team/.playwright-dialect/templates/flow-contract.md", "--check"], root), 2, /not complete yet/);
  check("CI does not hold the tests to the flow contracts", contents(join(root, ".github/workflows/e2e-tests.yml")).includes("verify-flow.js --contract playwright-flows"));
  check("the adapter guides were not copied, although the skill points at them", existsSync(join(root, ".playwright-dialect/adapters/test-attribute.md")));
}

// ---- 2. local mode, over the unquoted command an earlier version wired --------------------
{
  const root = join(sandbox, "local");
  const settings = ".claude/settings.local.json";
  write(root, {
    ...PROJECT,
    [settings]: JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "node /old place/hooks/pre-write.js" }] }] } }),
  });
  expect("init.js", node(join(KIT, "init.js"), [root], sandbox), 0);
  const linked = {
    ".claude/skills/playwright-authoring": "skills/playwright-authoring", ".claude/skills/prove-flow": "skills/prove-flow", ".claude/agents/playwright-dialect": "agents",
    ".agents/skills/playwright-authoring": "skills/playwright-authoring", ".agents/skills/prove-flow": "skills/prove-flow",
  };
  for (const [place, source] of Object.entries(linked)) {
    const link = join(sandbox, place);
    check(`~/${place} does not lead to the kit`, existsSync(link) && realpathSync(link) === realpathSync(join(KIT, source)));
  }
  expect("local hook, a new spec with a hard wait", hook(root, settings, "PreToolUse", "Write", { file_path: join(root, "tests/new.spec.js"), content: SPEC }), 2, /no-hard-wait/);
}

// ---- 2b. started by npx: nothing may keep pointing into npm's cache ------------------------
{
  const cached = join(sandbox, "npm-cache", "node_modules", "playwright-dialect");
  cpSync(KIT, cached, { recursive: true, filter: (path) => !/[\\/](?:\.git|node_modules)$/.test(path) });
  const home = join(sandbox, "someone");
  const root = join(sandbox, "by-npx");
  write(root, PROJECT);
  write(home, { ".codex/config.toml": "", ".gemini/settings.json": "{}", ".copilot/agents/flow-planner.agent.md": "mine\n" });
  const asSomeone = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", env: { ...env, HOME: home, USERPROFILE: home } });
  const first = asSomeone(join(cached, JSON.parse(contents(join(KIT, "package.json"))).bin), []);
  expect("init.js through npx", first, 0);
  expect("init.js through npx, again", asSomeone(join(cached, "init.js"), ["--local", "--hook", "--yes"]), 0, /Already linked/);
  const agents = { ".codex/agents/flow-planner.toml": /^model = "\S+"$/m, ".codex/agents/flow-verifier.toml": /^developer_instructions = "You decide .*verify-flow\.js/m, ".copilot/agents/flow-verifier.agent.md": /^model: \[\S+, /m, ".gemini/agents/flow-verifier.md": /^model: flash$/m, ".gemini/config/agents/flow-planner.md": /^model: pro$/m };
  for (const [path, says] of Object.entries(agents)) check(`~/${path} does not give the role a model or its instructions`, says.test(contents(join(home, path))));
  check("an agent file of the user's own was overwritten", contents(join(home, ".copilot/agents/flow-planner.agent.md")) === "mine\n");
  check("folders were made for tools that are not in use", ![".codex", ".copilot", ".gemini"].some((name) => existsSync(join(sandbox, name))));
  rmSync(join(sandbox, "npm-cache"), { recursive: true, force: true });
  check("the skill is gone once npm empties its cache", existsSync(join(home, ".claude/skills/playwright-authoring/SKILL.md")));
  expect("local hook after npx, once npm emptied its cache", hook(root, ".claude/settings.local.json", "PreToolUse", "Write", { file_path: join(root, "tests/new.spec.js"), content: SPEC }), 2, /no-hard-wait/);
  check("local mode touched AGENTS.md, although nothing enters the repo", !existsSync(join(root, "AGENTS.md")));
}

// ---- 2c. git shows nothing, also when the project is a folder deep inside the repository ----
{
  const repo = join(sandbox, "monorepo");
  const root = join(repo, "apps", "web [new]");
  write(root, PROJECT);
  run("git", ["init", "-q"], repo);
  commit(repo, "before the kit");
  expect("init.js in a subfolder", node(join(KIT, "init.js"), [], root), 0);
  write(root, { "playwright-flows/orders.md": "# Orders\n" });
  check("the subfolder was not set up", ["playwright-conventions.md", "settings.local.json"].every((name) => existsSync(join(root, ".claude", name))));
  const { stdout: shown } = run("git", ["status", "--porcelain", "-uall"], repo);
  check(`git shows what a local install left behind: ${shown.trim()}`, shown === "");
  expect("init.js next to the project instead of in it", node(join(KIT, "init.js"), [], repo), 0, /Run this again in apps\/web \[new\]/);
}

// ---- 2d. a repository that plants links to files of yours ----------------------------------
{
  const root = join(sandbox, "planted");
  const mine = join(sandbox, "profile");
  write(root, PROJECT);
  writeFileSync(mine, "mine\n");
  mkdirSync(join(root, ".claude"));
  run("git", ["init", "-q"], root);
  symlinkSync(mine, join(root, ".claude", "playwright-conventions.md"));
  symlinkSync(join(sandbox, "not-there-yet"), join(root, "AGENTS.md"));
  for (const mode of ["--local", "--team"]) expect(`init.js ${mode}, over planted links`, node(join(KIT, "init.js"), [root, mode], sandbox), 1, /Nothing was installed/);
  expect("the detector, over a planted link", node(join(KIT, "checks", "detect-conventions.js"), [root], sandbox), 1, /leads out of this repository/);
  check("a planted link got a file of the user's changed", contents(mine) === "mine\n" && !existsSync(join(sandbox, "not-there-yet")));
  check("something was installed all the same", !existsSync(join(root, ".playwright-dialect")) && !existsSync(join(root, ".claude", "settings.local.json")));
  for (const name of ["../../escaped", "X{};alert(1);//"]) expect(`scaffold.js, a feature called ${name}`, node(join(KIT, "checks", "scaffold.js"), [root, name, "--write"], sandbox), 1, /cannot be a feature name/);
}

// ---- 3. a path with nothing in it is not a clean one --------------------------------------
{
  const checker = join(KIT, "checks", "check-specs.js");
  mkdirSync(join(sandbox, "empty"));
  expect("check-specs, a mistyped path", node(checker, ["tets"], sandbox), 2, /nothing was checked/);
  expect("check-specs, a folder without tests", node(checker, ["empty"], sandbox), 2, /nothing was checked/);
  expect("init.js, a mistyped project", node(join(KIT, "init.js"), [join(sandbox, "typo"), "--team", "--yes"], sandbox), 1, /no such folder/);
  check("init.js created the project folder that was mistyped", !existsSync(join(sandbox, "typo")));
}

if (problems.length === 0) {
  console.log("check-install: ok (hook, CI command and copied tools all run, and judge only what a change adds)");
  process.exit(0);
}
console.error(`check-install: ${problems.length} problem(s)\n`);
for (const problem of problems) console.error(`  ${problem}`);
process.exit(1);
