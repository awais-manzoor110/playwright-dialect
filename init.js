#!/usr/bin/env node
// One command, no questions. It sets the kit up for the person who runs it:
//
//   The skills and agents are linked into their home folder, where the agents look for them. The
//   dialect file and the pre-write hook go in the project's .claude, and git is told to overlook
//   them in this clone only. Nobody else sees a difference.
//
// --team is for a project that wants the rules held in CI as well. It copies the skills, the agents
// and every tool into the repo, to be committed.
//
// New tests get the language the suite already has. --ts or --js says otherwise, and that choice is
// pinned into the conventions file, so it survives regeneration: exactly the migration case.
//
// Usage, from the project's folder, or with a clone of the kit from anywhere:
//   npx github:awais-manzoor110/playwright-dialect [the same options]
//   node <kit>/init.js [<project-dir>] [--ts | --js] [--no-hook] [--scaffold <Feature>] [--team]
//
// --local, --hook and --yes are what it does anyway. They are still accepted.
// Safe to re-run: every step is idempotent, and switching modes undoes the other one's ignore.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { leadsOutside } from "./checks/lib/walk.js";

let KIT = dirname(fileURLToPath(import.meta.url));
/** Started by npx, the kit sits in a cache that npm may empty at any time. */
const FROM_NPM = KIT.split(sep).includes("node_modules");
/** Where the kit lives for one person: the README clones it here, and npx leaves a copy here. */
const MY_KIT = join(homedir(), ".playwright-dialect");
/** What Claude Code loads by itself: where it looks, under `.claude`, and what the kit calls it. */
const LOADED = {
  "skills/playwright-authoring": "skills/playwright-authoring",
  "skills/prove-flow": "skills/prove-flow",
  "agents/playwright-dialect": "agents",
};
/**
 * The other tools do not read Claude Code's agents, so each gets the two roles in its own format, on a model that suits
 * the role. The plan needs judgement, and nothing later makes up for a scenario that nobody thought of. The verifier
 * has verify-flow.js for the hard part, so a mid-range model will do, but not the cheapest: it has the last word.
 * What Claude Code uses is in agents/*.md. Prefer a name that a tool keeps up to date by itself, such as `pro`.
 */
const MODELS = {
  "flow-planner": {
    codex: { model: "gpt-6.2-sol", model_reasoning_effort: "high" },
    copilot: { model: ["claude-opus-5.6", "claude-opus-5.5", "gpt-6.2-sol"] },
    gemini: { model: "pro" },
  },
  "flow-verifier": {
    codex: { model: "gpt-6.2-sol", model_reasoning_effort: "medium" },
    copilot: {
      model: ["claude-sonnet-5.6", "claude-sonnet-5.5", "gpt-6.2-sol"],
    },
    gemini: { model: "flash" },
  },
};
const WRITTEN_BY_US =
  "Written by playwright-dialect. Run its install command again to update it; remove this line to keep your own changes.";
/** JSON's strings are TOML's as well. */
const toml = (fields, body) =>
  `# ${WRITTEN_BY_US}\n${Object.entries({
    ...fields,
    developer_instructions: body,
  })
    .map(([key, value]) => `${key} = ${JSON.stringify(value)}\n`)
    .join("")}`;
const markdown = (fields, body) =>
  `---\n${Object.entries(fields)
    .map(
      ([key, value]) =>
        `${key}: ${Array.isArray(value) ? `[${value.join(", ")}]` : value}\n`,
    )
    .join("")}---\n${body.trimEnd()}\n\n<!-- ${WRITTEN_BY_US} -->\n`;
/** Where each tool keeps a person's own agents. Its folder being there is how we know that it is in use. */
const OTHER_TOOLS = [
  {
    tool: "Codex",
    models: "codex",
    home: process.env.CODEX_HOME ?? join(homedir(), ".codex"),
    file: "agents/<name>.toml",
    format: toml,
  },
  {
    tool: "Copilot",
    models: "copilot",
    home: process.env.COPILOT_HOME ?? join(homedir(), ".copilot"),
    file: "agents/<name>.agent.md",
    format: markdown,
  },
  // It gives an agent 10 minutes and 30 turns, and refuses a file with a field it does not know.
  {
    tool: "Gemini CLI",
    models: "gemini",
    home: join(homedir(), ".gemini"),
    file: "agents/<name>.md",
    format: markdown,
    more: { max_turns: 60, timeout_mins: 30 },
  },
  {
    tool: "Antigravity",
    models: "gemini",
    home: join(homedir(), ".gemini"),
    file: "config/agents/<name>.md",
    format: markdown,
  },
];
const CONVENTIONS = ".claude/playwright-conventions.md";
const LOCAL_SETTINGS = ".claude/settings.local.json";
const SHARED_SETTINGS = ".claude/settings.json";
const VENDOR_DIR = ".playwright-dialect";
/** Everything the skills and agents call `<kit>/…`. Laid out as in the kit, so each path means the same there. */
const VENDORED = [
  "checks/check-specs.js",
  "checks/detect-conventions.js",
  "checks/scaffold.js",
  "checks/verify-flow.js",
  "checks/lib/baseline.js",
  "checks/lib/flow-contract.js",
  "checks/lib/flow-probe.js",
  "checks/lib/flow-rules.js",
  "checks/lib/rules.js",
  "checks/lib/spec-pattern.js",
  "checks/lib/tokenize.js",
  "checks/lib/walk.js",
  "hooks/pre-write.js",
  "adapters",
  "templates/flow-contract.md",
];
/** The contracts the planner writes. Not in `.claude`, where an agent has to ask before every write. */
const CONTRACTS = "playwright-flows";
const HOOK_EVENTS = {
  UserPromptSubmit: null, // knows no matcher: the hook reads the prompt itself
  PreToolUse: "Write|Edit|MultiEdit|Bash|PowerShell",
  // Nothing says up front which files a command or an MCP tool will write, so those come after.
  PostToolUse: "Bash|PowerShell|mcp__.*",
  PostToolUseFailure: "Bash|PowerShell|mcp__.*",
};
/** Agents that do not load `.claude` by themselves read this file, so it tells them where to look. */
const AGENTS = "AGENTS.md";
const AGENTS_BLOCK = `<!-- playwright-dialect:start (init.js rewrites everything up to playwright-dialect:end) -->
## Playwright tests

- Asked for new Playwright tests, for a feature, a user flow or a GitHub issue? Read \`.claude/skills/prove-flow/SKILL.md\`
  and follow it to its report, whichever agent you are: plan, write, prove. Its two roles are in
  \`.claude/agents/playwright-dialect/\`. If you cannot start subagents, give each role a session of its own:
  whoever wrote a test does not get to judge it.
- To change a test that exists, \`.claude/skills/playwright-authoring/SKILL.md\` is enough. This project's own
  conventions are in \`${CONVENTIONS}\`.
- Never commit, push or open a pull request on your own. The user reviews the code first.
- Before you call a test done, run \`node ${VENDOR_DIR}/checks/check-specs.js <files>\` and fix what it reports.
<!-- playwright-dialect:end -->`;
const WORKFLOW = ".github/workflows/e2e-authoring-rules.yml";
const TEST_WORKFLOW = ".github/workflows/e2e-tests.yml";
const IGNORE_MARKER =
  "# playwright-dialect — generated locally, never committed";
const AUTHOR = "Rana Awais Manzoor";
const AUTHOR_URL = "github.com/awais-manzoor110";
const TAGLINE = "Tests that look like the tests you already have.";
// "DIALECT" in the standard figlet font, inlined as a literal: the kit ships zero dependencies,
// and CI asserts none creep in, so a banner is not worth a package.
const BANNER_ART = [
  " ____   ___     _     _      _____   ____  _____ ",
  "|  _ \\ |_ _|   / \\   | |    | ____| / ___||_   _|",
  "| | | | | |   / _ \\  | |    |  _|  | |      | |  ",
  "| |_| | | |  / ___ \\ | |___ | |___ | |___   | |  ",
  "|____/ |___|/_/   \\_\\|_____||_____| \\____|  |_|  ",
];

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
// A value flag consumes its argument by index, so `init.js --language ts` cannot mistake `ts`
// for the project directory. Every flagValue() call must therefore run before `positional`.
const consumedIndexes = new Set();
const flagValue = (name) => {
  const at = argv.indexOf(`--${name}`);
  if (at === -1) return null;
  const next = argv[at + 1];
  if (next === undefined || next.startsWith("--")) return null;
  consumedIndexes.add(at + 1);
  return next;
};
const scaffoldName = flag("scaffold")
  ? (flagValue("scaffold") ?? "Example")
  : null;
const languageValue = flagValue("language");
const languageFlag = flag("ts") ? "ts" : flag("js") ? "js" : languageValue;
const positional = argv.filter(
  (a, i) => !a.startsWith("--") && !consumedIndexes.has(i),
);
const target = resolve(positional[0] ?? ".");

const done = [];
const notes = [];

const languageLabel = (language) =>
  language === "ts" ? "TypeScript" : "JavaScript";

/**
 * What to pin, if anything. Without a flag the detector keeps an earlier pin and otherwise follows the suite.
 * @param {{ decisions: any, specFiles: number }} detected
 * @returns {"ts" | "js" | "auto" | null}
 */
function languageToPin({ decisions, specFiles }) {
  if (["ts", "js", "auto"].includes(languageFlag)) {
    if (
      languageFlag !== "auto" &&
      languageFlag !== decisions.language &&
      specFiles > 0
    ) {
      notes.push(
        `The ${specFiles} existing spec(s) are ${languageLabel(decisions.language)}, but new files will be ${languageLabel(languageFlag)}, as you asked.`,
      );
    }
    return languageFlag;
  }
  if (languageFlag)
    notes.push(`Ignored --language ${languageFlag}: expected ts or js.`);
  if (specFiles === 0 && !decisions.languagePinned)
    notes.push(
      `No tests to read, so ${languageLabel(decisions.language)} is a guess from the project's files. Run it again with --ts or --js to change it.`,
    );
  return null;
}

// ---- skills and agents --------------------------------------------------------
// A copy is the last resort, and it has to be recognisable as ours on the next run so it can be
// refreshed rather than mistaken for something the user put there by hand.
const COPY_MARKER = ".playwright-dialect-copy";

/**
 * Point a folder in ~/.claude at the kit. A symlink is the goal — it tracks the kit, so
 * `git pull` in the kit updates the skill or agent. Windows only grants symlink rights to an elevated
 * shell or one with Developer Mode enabled, so fall back to a directory junction (no privilege
 * needed, same effect) and, failing that, to a copy that the next run refreshes.
 */
function linkForMe(source, link) {
  mkdirSync(dirname(link), { recursive: true });
  let current = null;
  let isCopy = false;
  try {
    current = lstatSync(link).isSymbolicLink()
      ? resolve(dirname(link), readlinkSync(link))
      : link;
    isCopy = current === link && existsSync(join(link, COPY_MARKER));
  } catch {
    current = null;
  }
  if (current === source) return done.push(`Already linked: ${link}`);
  if (isCopy) return copyForMe(source, link, "Refreshed");
  if (current !== null) {
    return notes.push(
      `${link} already exists and points at ${current}. Leaving it alone — remove it and re-run if you meant to replace it.`,
    );
  }

  try {
    symlinkSync(source, link, "dir");
    return done.push(`Linked ${link} → ${source}`);
  } catch (error) {
    // Only a permission refusal is worth working around; anything else is a real failure.
    if (!["EPERM", "EACCES", "ENOSYS"].includes(error.code)) throw error;
  }
  try {
    // A junction is Windows' unprivileged directory link. The type is ignored on POSIX, where
    // this second attempt simply fails the same way the first did and we fall through to a copy.
    symlinkSync(source, link, "junction");
    return done.push(
      `Linked ${link} → ${source} (junction — Windows refused a symlink)`,
    );
  } catch (error) {
    notes.push(
      `Your account cannot create links here (${error.code}), so ${link} is a copy instead of a link. Enable Developer Mode on Windows, or run the shell as administrator, if you would rather have a link that tracks the kit.`,
    );
  }
  copyForMe(source, link, "Copied");
}

/** @param {string} source @param {string} link @param {"Copied" | "Refreshed"} verb */
function copyForMe(source, link, verb) {
  rmSync(link, { recursive: true, force: true });
  cpSync(source, link, { recursive: true });
  writeFileSync(
    join(link, COPY_MARKER),
    `Copied from ${source} by init.js. Re-run init.js to refresh; delete this file to keep local edits.\n`,
    "utf8",
  );
  done.push(
    `${verb} ${link} — a copy, so re-run init.js after updating the kit`,
  );
}

function writeOtherAgents() {
  for (const { tool, models, home, file, format, more } of OTHER_TOOLS) {
    if (!existsSync(home)) continue;
    for (const [name, choice] of Object.entries(MODELS)) {
      const path = join(home, file.replace("<name>", name));
      if (
        existsSync(path) &&
        !readFileSync(path, "utf8").includes(WRITTEN_BY_US)
      ) {
        notes.push(
          `${path} is not ours, or you made it your own, so it was left alone.`,
        );
        continue;
      }
      const [, frontmatter, body] = /^---\n([\s\S]*?)\n---\n+([\s\S]*)$/.exec(
        readFileSync(join(KIT, "agents", `${name}.md`), "utf8").replace(
          /\r\n/g,
          "\n",
        ),
      );
      const [, description] = /^description: (.+)$/m.exec(frontmatter);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        format({ name, description, ...choice[models], ...more }, body),
        "utf8",
      );
    }
    done.push(
      `Gave ${tool} the planner and the verifier, in ${dirname(join(home, file))}`,
    );
  }
}

function copyIntoProject() {
  for (const [place, source] of Object.entries(LOADED)) {
    const destination = join(target, ".claude", place);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(join(KIT, source), destination, { recursive: true });
    const mine = join(homedir(), ".claude", place);
    if (existsSync(mine))
      notes.push(
        `You also have ${mine}. Two with one name is ambiguous — the project's copy is the one this repo's contributors get, so consider removing yours while working here.`,
      );
  }
  done.push(
    "Copied the skills and agents into .claude/ — Claude Code loads them for everyone who opens the project",
  );
}

/** Leave the rest of the file alone: it is the project's, and only the block between the markers is ours. */
function pointAgents() {
  const file = join(target, AGENTS);
  const before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const ours =
    /<!-- playwright-dialect:start[\s\S]*?playwright-dialect:end -->/;
  const after = ours.test(before)
    ? before.replace(ours, () => AGENTS_BLOCK)
    : `${before.trimEnd()}${before.trim() ? "\n\n" : ""}${AGENTS_BLOCK}\n`;
  if (after !== before) writeFileSync(file, after, "utf8");
  done.push(
    `${AGENTS} tells Cursor, Codex, Copilot and other agents where the skills are`,
  );
}

/** Out of npm's cache, to a place the links in ~/.claude can rely on. A clone that is there already wins. */
function settleKit() {
  if (existsSync(join(MY_KIT, ".git")))
    notes.push(
      `Used your clone in ${MY_KIT}. Run \`git pull\` there to update it.`,
    );
  else {
    cpSync(KIT, MY_KIT, { recursive: true });
    done.push(
      `Copied the kit to ${MY_KIT}. Run the same command again to update it`,
    );
  }
  KIT = MY_KIT;
}

/** Copy the tools in, self-contained, so CI and teammates need nothing else. */
function vendorKit() {
  const destination = join(target, VENDOR_DIR);
  for (const path of VENDORED)
    cpSync(join(KIT, path), join(destination, path), { recursive: true });
  // An earlier version kept these three at the top.
  for (const old of ["check-specs.js", "pre-write.js", "lib"])
    rmSync(join(destination, old), { recursive: true, force: true });
  // Its own type:module, so the vendored copy works whether or not the host project is ESM.
  writeFileSync(
    join(destination, "package.json"),
    `${JSON.stringify({ name: "playwright-dialect-vendored", private: true, type: "module" }, null, 2)}\n`,
  );
  writeFileSync(
    join(destination, "README.md"),
    [
      "# playwright-dialect (vendored)",
      "",
      "A self-contained copy of the checker, the convention detector, the generator, the verifier and",
      "their guides, committed so CI and every teammate can use them without cloning anything. Do not",
      "edit these files here — change them in the kit and re-run `init.js <project> --team` to refresh them.",
      "",
      "    node .playwright-dialect/checks/check-specs.js <paths>       # check what was written",
      "    node .playwright-dialect/checks/detect-conventions.js .     # re-read the suite",
      "    node .playwright-dialect/checks/scaffold.js . <Feature>     # generate a first test",
      "    node .playwright-dialect/checks/verify-flow.js <spec>       # prove that a test can fail",
      "",
    ].join("\n"),
  );
  done.push(
    `Copied the checker, detector, generator, verifier and guides into ${VENDOR_DIR}/ — self-contained, no dependencies`,
  );
}

// ---- dialect --------------------------------------------------------------
/**
 * Read the project WITHOUT writing anything, so the language question can state what is
 * actually there before the answer is committed to disk.
 * @returns {{ decisions: any, specFiles: number } | null}
 */
function peekConventions() {
  if (resolve(target) === KIT) {
    notes.push(
      "Target is the kit itself, so conventions were not generated. Point init.js at a real project.",
    );
    return null;
  }
  const json = spawnSync(
    process.execPath,
    [join(KIT, "checks", "detect-conventions.js"), target, "--json"],
    { encoding: "utf8" },
  );
  if (json.status !== 0) {
    notes.push(
      `detect-conventions failed: ${(json.stderr || json.stdout || "").trim() || "unknown error"}`,
    );
    return null;
  }
  try {
    return JSON.parse(json.stdout);
  } catch {
    notes.push(
      "detect-conventions produced output that could not be parsed, so nothing was written.",
    );
    return null;
  }
}

/** @param {"ts" | "js" | "auto" | null} language @returns {boolean} */
function writeConventions(language) {
  const result = spawnSync(
    process.execPath,
    [
      join(KIT, "checks", "detect-conventions.js"),
      ".",
      ...(language ? ["--language", language] : []),
    ],
    // From inside, so the file it writes names no folder on this machine: team mode commits it.
    { encoding: "utf8", cwd: target },
  );
  if (result.status !== 0) {
    notes.push(
      `detect-conventions failed: ${(result.stderr || result.stdout || "").trim() || "unknown error"}`,
    );
    return false;
  }
  done.push(
    result.stdout
      .trim()
      .replace(
        /^detect-conventions: wrote \S+/,
        `Read the project into ${CONVENTIONS}`,
      ),
  );
  if (language === "auto")
    done.push(
      "Cleared the language pin: new files follow whatever the suite uses",
    );
  else if (language)
    done.push(`Pinned ${languageLabel(language)} for new files`);
  return true;
}

// ---- enforcement ----------------------------------------------------------
/** @param {"local" | "team"} mode */
function wireHook(mode) {
  if (flag("no-hook")) return;
  const shared = mode === "team";
  const settingsPath = join(target, shared ? SHARED_SETTINGS : LOCAL_SETTINGS);
  // From the project's root rather than the working directory, which moves with every `cd`. As an
  // argument rather than one long command, so that no shell gets to split it at a space or, on
  // Windows, to read the variable its own way.
  const script = `${shared ? `\${CLAUDE_PROJECT_DIR}/${VENDOR_DIR}` : KIT.split(sep).join("/")}/hooks/pre-write.js`;
  let settings = {};
  if (existsSync(settingsPath)) {
    try {
      settings = JSON.parse(readFileSync(settingsPath, "utf8"));
    } catch {
      notes.push(
        `${relative(target, settingsPath)} is not valid JSON, so the hook was not wired. Fix or delete it and re-run.`,
      );
      return;
    }
  }
  const before = JSON.stringify(settings);
  settings.hooks ??= {};
  for (const [event, matcher] of Object.entries(HOOK_EVENTS)) {
    const entries = (settings.hooks[event] ??= []);
    // An earlier version did not look at commands before they ran.
    for (const entry of entries)
      if (
        entry?.matcher === "Write|Edit|MultiEdit" &&
        JSON.stringify(entry.hooks ?? "").includes("pre-write.js")
      )
        entry.matcher = matcher;
    const wired = entries
      .flatMap((entry) => entry?.hooks ?? [])
      .find((h) => `${h?.command} ${h?.args}`.includes("pre-write.js"));
    if (!wired)
      entries.push({
        ...(matcher && { matcher }),
        hooks: [{ type: "command", command: "node", args: [script] }],
      });
    // From an earlier run: the kit may have moved since, or be called in a way that breaks on a space.
    else if (/^node( "?[^"]*pre-write\.js"?)?$/.test(wired.command))
      Object.assign(wired, { command: "node", args: [script] });
  }
  if (JSON.stringify(settings) === before)
    return done.push(
      `Hook already wired in ${shared ? SHARED_SETTINGS : LOCAL_SETTINGS}`,
    );
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  done.push(
    `Wired the hook into ${shared ? SHARED_SETTINGS : LOCAL_SETTINGS} — a write that adds a violation is refused, and no commit or push happens without your yes`,
  );
}

/**
 * Every folder that holds a spec or a page object, leaving out those inside another one.
 * @param {{ decisions: any, specDirs: object, poDirs: object }} detected
 */
function foldersToCheck({ decisions, specDirs, poDirs }) {
  const all = [
    ...new Set([
      decisions.specDir,
      decisions.pageObjectDir,
      ...Object.keys(specDirs),
      ...Object.keys(poDirs),
    ]),
  ].filter((folder) => folder && existsSync(join(target, folder)));
  return all.filter(
    (folder) =>
      !all.some(
        (other) =>
          other !== folder && (other === "." || folder.startsWith(`${other}/`)),
      ),
  );
}

/** @param {string[]} folders */
function writeWorkflow(folders) {
  const file = join(target, WORKFLOW);
  const present = existsSync(file);
  // One that calls the checker where an earlier version put it would now fail on every run.
  if (
    present &&
    !readFileSync(file, "utf8").includes(`${VENDOR_DIR}/check-specs.js`)
  )
    return done.push(`Workflow already present: ${WORKFLOW}`);
  const quoted = folders.map((folder) =>
    /^[\w./@-]+$/.test(folder)
      ? folder
      : `'${folder.replaceAll("'", `'\\''`)}'`,
  );
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `name: E2E authoring rules

# Added by playwright-dialect (team mode). Runs the vendored checker in .playwright-dialect/,
# so this needs nothing installed and no access to the kit. Only a violation that the change itself
# adds fails the run. Drop "--since HEAD^" to hold the whole suite to the rules.
on:
  pull_request:
  push:
    branches: [main, master]

permissions:
  contents: read

jobs:
  invariants:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 2
          persist-credentials: false
      - uses: actions/setup-node@v6
        with:
          node-version: lts/*
      - name: Playwright authoring invariants
        run: node ${VENDOR_DIR}/checks/check-specs.js --since HEAD^ ${quoted.join(" ")}
`,
    "utf8",
  );
  if (present)
    notes.push(
      `Rewrote ${WORKFLOW}, because the checker it called has moved. If you had edited it, \`git diff\` shows what to put back.`,
    );
  done.push(
    `${present ? "Updated" : "Added"} ${WORKFLOW} — a pull request fails on the violations it adds`,
  );
}

const INSTALL = {
  "pnpm-lock.yaml": "npx --yes corepack pnpm install --frozen-lockfile",
  "yarn.lock": "npx --yes corepack yarn install",
  "bun.lock": "npx --yes bun install --frozen-lockfile",
  "bun.lockb": "npx --yes bun install --frozen-lockfile",
  "package-lock.json": "npm ci",
};

/**
 * Rules on how a test is written are worth little if nothing ever runs it. A runner can only do
 * that when it can start the app, which is exactly what `webServer` in the config describes.
 * @param {{ hasWebServer?: boolean }} config
 */
function writeTestWorkflow(config) {
  const folder = dirname(join(target, TEST_WORKFLOW));
  const manifest = join(target, "package.json");
  let scripts = {};
  try {
    scripts = JSON.parse(readFileSync(manifest, "utf8")).scripts ?? {};
  } catch {
    // No package.json, or not a readable one: then nothing runs the tests by name.
  }
  const names = Object.keys(scripts)
    .filter((name) => /playwright test/.test(scripts[name]))
    .map((name) => name.replace(/[^\w:-]/g, "\\$&"));
  const runsTests = new RegExp(
    [
      "playwright test",
      ...names.map(
        (name) => `\\b(?:npm|pnpm|yarn|bun)(?: run)? ${name}(?![\\w:-])`,
      ),
    ].join("|"),
  );
  const already =
    existsSync(folder) &&
    readdirSync(folder).find(
      (name) =>
        /\.ya?ml$/.test(name) &&
        runsTests.test(readFileSync(join(folder, name), "utf8")),
    );
  if (already) {
    if (
      existsSync(join(target, CONTRACTS)) &&
      !readFileSync(join(folder, already), "utf8").includes("verify-flow.js")
    ) {
      notes.push(
        `CI runs the tests but does not hold them to the contracts in ${CONTRACTS}/. Add this step after them: node ${VENDOR_DIR}/checks/verify-flow.js --contract ${CONTRACTS}`,
      );
    }
    return done.push(
      `CI already runs the tests, in .github/workflows/${already}`,
    );
  }
  if (!config.hasWebServer) {
    return notes.push(
      "CI checks how the tests are written but does not run them: playwright.config has no `webServer`, so a runner could not start your app. Add one and re-run, or run them from a workflow of your own.",
    );
  }
  const install =
    INSTALL[
      Object.keys(INSTALL).find((lock) => existsSync(join(target, lock)))
    ] ?? "npm install";
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(target, TEST_WORKFLOW),
    `name: E2E tests

# Added by playwright-dialect (team mode). playwright.config starts the app through \`webServer\`.
# Anything else the tests need, such as a database or secrets, has to be added here.
on:
  pull_request:
  push:
    branches: [main, master]

permissions:
  contents: read

jobs:
  tests:
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - uses: actions/setup-node@v6
        with:
          node-version: lts/*
      - run: ${install}
      - run: npx playwright install --with-deps
      - run: npx playwright test
      # Breaks the app under each test that a flow contract asks for, so that none goes hollow later.
      - if: \${{ hashFiles('${CONTRACTS}/*.md') != '' }}
        run: node ${VENDOR_DIR}/checks/verify-flow.js --contract ${CONTRACTS}
      - uses: actions/upload-artifact@v5
        if: \${{ !cancelled() }}
        with:
          name: playwright-report
          path: playwright-report/
`,
    "utf8",
  );
  done.push(
    `Added ${TEST_WORKFLOW} — pull requests run the tests; check that \`webServer\` starts everything they need`,
  );
}

// ---- generated files: local-only, or committed ----------------------------
/** @param {"local" | "team"} mode */
function manageIgnore(mode) {
  // Asked of git, because the project may be a folder deep inside the repository, a worktree or a submodule.
  const git = spawnSync(
    "git",
    ["rev-parse", "--git-path", "info/exclude", "--show-prefix"],
    { cwd: target, encoding: "utf8" },
  );
  if (git.status !== 0) {
    return notes.push(
      "Not a git repository, so nothing was ignored or committed — the generated files are simply local.",
    );
  }
  const [excludePath, prefix] = git.stdout.split("\n");
  const excludeFile = resolve(target, excludePath);
  const below =
    prefix && !flag("gitignore")
      ? `/${prefix.replace(/[\\*?[]/g, "\\$&")}`
      : "";
  const entries = [CONVENTIONS, LOCAL_SETTINGS, `${CONTRACTS}/`].map(
    (entry) => below + entry,
  );
  const existing = existsSync(excludeFile)
    ? readFileSync(excludeFile, "utf8")
    : "";

  if (mode === "team") {
    // Team mode means these files are the shared artefact. Undo any earlier local run.
    if (!existing.split("\n").some((line) => entries.includes(line.trim()))) {
      return done.push(
        "Generated files are committable — nothing is ignored in team mode",
      );
    }
    const kept = existing
      .split("\n")
      .filter(
        (line) =>
          line.trim() !== IGNORE_MARKER && !entries.includes(line.trim()),
      );
    writeFileSync(excludeFile, kept.join("\n"), "utf8");
    return done.push(
      "Removed the local-only ignore from .git/info/exclude — these files are now meant to be committed",
    );
  }

  const file = flag("gitignore") ? join(target, ".gitignore") : excludeFile;
  // Read whichever file is about to be written. Falling back to the exclude file's contents
  // here copied git's default boilerplate into a project's fresh .gitignore.
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  const missing = entries.filter(
    (entry) => !current.split("\n").some((line) => line.trim() === entry),
  );
  if (missing.length === 0)
    return done.push(`Already ignored in ${relative(target, file) || file}`);
  mkdirSync(dirname(file), { recursive: true });
  const separator = current.length === 0 || current.endsWith("\n") ? "" : "\n";
  const block = current.includes(IGNORE_MARKER)
    ? missing
    : [IGNORE_MARKER, ...missing];
  writeFileSync(file, `${current}${separator}${block.join("\n")}\n`, "utf8");
  done.push(
    flag("gitignore")
      ? "Ignored via .gitignore — shared with the team (you will need to commit that line)"
      : "Ignored via .git/info/exclude — local to this clone, and the rule itself is untracked, so nobody has to commit anything",
  );
}

/** @param {"ts" | "js" | "auto"} language */
function scaffold(language) {
  if (scaffoldName === null) return;
  const result = spawnSync(
    process.execPath,
    [
      join(KIT, "checks", "scaffold.js"),
      target,
      scaffoldName,
      "--write",
      "--language",
      language,
    ],
    { encoding: "utf8" },
  );
  const output = (result.stdout || "").trim();
  if (result.status !== 0)
    return notes.push(`scaffold failed: ${(result.stderr || output).trim()}`);
  for (const line of output.split("\n")) {
    if (/^\s*(?:wrote:|skipped)/.test(line)) done.push(line.trim());
    if (/^\s*register /.test(line)) notes.push(line.trim());
  }
}

/** Sign-off, printed only after a run that actually installed something. */
function banner() {
  // Emit escape codes only where something will render them: piping into a file or a grep,
  // or a NO_COLOR environment, should get clean text.
  const colour =
    Boolean(process.stdout.isTTY) &&
    !process.env.NO_COLOR &&
    process.env.TERM !== "dumb";
  const paint = (code, text) =>
    colour ? `\u001b[${code}m${text}\u001b[0m` : text;
  console.log("");
  for (const line of BANNER_ART) console.log(paint("36", line));
  console.log(`\n  ${TAGLINE}\n`);
  console.log(`  ${paint("1", "Enjoy Playwright Dialect")}`);
  console.log(`  built by ${AUTHOR} · ${AUTHOR_URL}\n`);
}

function summarise() {
  const file = join(target, CONVENTIONS);
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  const block = text.match(/## Decisions for new files\n\n([\s\S]*?)\n\n/);
  if (block) {
    console.log("\nWhat it read from this project:");
    for (const row of block[1].split("\n")) {
      const cells = row
        .split("|")
        .map((c) => c.trim())
        .filter(Boolean);
      if (
        cells.length !== 2 ||
        cells[0] === "Question" ||
        cells[0].startsWith("---")
      )
        continue;
      console.log(`  ${cells[0]}: ${cells[1].replace(/\*\*/g, "")}`);
    }
  }
  if (scaffoldName === null && /\*\*0 spec file\(s\)\*\*/.test(text)) {
    console.log(
      "\n  No tests found, so there was no dialect to read. Either decide the conventions up",
    );
    console.log(
      `  front by copying ${join(KIT, "templates", "playwright-conventions-stub.md")}`,
    );
    console.log(
      `  over ${CONVENTIONS}, or re-run with --scaffold <Feature> to generate a first test.`,
    );
  }
}

const mode = flag("team") ? "team" : "local";
if (FROM_NPM && mode === "local") settleKit();
console.log(
  `playwright-dialect — ${mode === "team" ? "for the whole team" : "only for you"}\n  kit:     ${KIT}\n  project: ${target}\n`,
);

/** Every file below a path in the kit, by its place in there. */
const filesIn = (path) =>
  lstatSync(join(KIT, path)).isDirectory()
    ? readdirSync(join(KIT, path)).flatMap((name) => filesIn(join(path, name)))
    : [path];
const written =
  mode === "local"
    ? [CONVENTIONS, LOCAL_SETTINGS, ".gitignore"]
    : [
        CONVENTIONS,
        SHARED_SETTINGS,
        AGENTS,
        WORKFLOW,
        TEST_WORKFLOW,
        ...["package.json", "README.md", ...VENDORED.flatMap(filesIn)].map(
          (path) => join(VENDOR_DIR, path),
        ),
        ...Object.entries(LOADED).flatMap(([place, source]) =>
          filesIn(source).map((path) =>
            join(".claude", place, relative(source, path)),
          ),
        ),
      ];
const planted = existsSync(target)
  ? written.filter((path) => leadsOutside(target, join(target, path)))
  : [];
if (planted.length > 0) {
  console.error(
    `Nothing was installed. These are links that lead out of this repository, and writing to them would change files elsewhere:\n  ${planted.join("\n  ")}\nRemove them if you did not make them.`,
  );
  process.exit(1);
}

// The kit sitting inside the project is almost always an accident — a shell that did not expand
// `~` when cloning, leaving a literal `~` directory here. It matters because the detector reads
// every spec under the project, and the kit's own example specs would then be read as yours.
if (!FROM_NPM && KIT.startsWith(`${target}${sep}`)) {
  notes.push(
    `The kit is inside the project (${relative(target, KIT)}). Move it somewhere outside this repo and re-run, otherwise the kit's example specs are read as this project's tests. A literal "~" directory usually means a shell that did not expand the tilde — clone with an explicit path such as C:\\Users\\<you>\\dev\\playwright-dialect.`,
  );
}

if (mode === "local" && !flag("no-link")) {
  for (const [place, source] of Object.entries(LOADED)) {
    linkForMe(join(KIT, source), join(homedir(), ".claude", place));
    // Where Codex, Copilot and others look for a person's own skills. They have no such place for agents.
    if (place.startsWith("skills/"))
      linkForMe(join(KIT, source), join(homedir(), ".agents", place));
  }
  writeOtherAgents();
} else if (mode === "local")
  notes.push("Skipped the symlink step (--no-link).");

const detected = peekConventions();
const language = detected && languageToPin(detected);
if (detected && !detected.config.file) {
  const { stdout } = spawnSync("git", ["ls-files", "*playwright.config.*"], {
    cwd: target,
    encoding: "utf8",
  });
  const elsewhere = [
    ...new Set(
      (stdout ?? "")
        .split("\n")
        .filter(Boolean)
        .map((path) => dirname(path)),
    ),
  ];
  notes.push(
    `There is no playwright.config in this folder. ${elsewhere.length > 0 ? `Run this again in ${elsewhere.join(" or ")}, where there is one.` : "No Playwright yet? Start with: npm init playwright@latest"}`,
  );
}

let decisions = null;
if (detected !== null && writeConventions(language)) {
  decisions = detected.decisions;
  if (mode === "team") {
    copyIntoProject();
    vendorKit();
    pointAgents();
  }
  wireHook(mode);
  scaffold(language ?? decisions.language);
  if (mode === "team") {
    const folders = foldersToCheck(detected);
    if (folders.length === 0) {
      notes.push(
        "No tests yet, so CI has nothing to do. Re-run with --team after the first one to add the workflows.",
      );
    } else {
      writeWorkflow(folders);
      writeTestWorkflow(detected.config);
      if (!existsSync(join(target, ".git")))
        notes.push(
          "GitHub only reads .github/workflows at the root of a repository, and this folder is not one. Move the workflows there and adjust their paths.",
        );
    }
  }
  manageIgnore(mode);
}

for (const line of done) console.log(`✓ ${line}`);
for (const line of notes) console.log(`! ${line}`);
if (decisions !== null) summarise();

if (decisions !== null) {
  console.log(`\nSomething wrong there? Correct it in ${CONVENTIONS}.`);
  console.log(
    '\nNow open a new session with your agent in this folder and ask: "Write tests for the checkout page."\n',
  );
  if (mode === "team") {
    console.log("Commit these to share the framework with the repo:");
    const shared = [
      CONVENTIONS,
      VENDOR_DIR,
      WORKFLOW,
      TEST_WORKFLOW,
      ".claude/skills",
      ".claude/agents",
      SHARED_SETTINGS,
      AGENTS,
    ];
    console.log(
      `  git add ${shared.filter((path) => existsSync(join(target, path))).join(" ")}`,
    );
  }
  // Last thing on screen, and only on success — "enjoy" over a failed install reads badly.
  banner();
} else {
  process.exitCode = 1;
}
