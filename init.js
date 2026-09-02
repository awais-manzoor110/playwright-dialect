#!/usr/bin/env node
// One-command setup, in one of two modes.
//
//   local (default)  Nothing enters the repo. The skill is linked into your own
//                    ~/.claude/skills, the dialect file is generated and excluded locally, and
//                    the pre-write hook (optional) lives in .claude/settings.local.json.
//                    Your teammates see no diff at all.
//
//   team             The framework becomes part of the project. The skill and the checker are
//                    copied in, the dialect file is committed, and a CI workflow runs the
//                    invariant checks on pull requests. A teammate clones the repo and has
//                    everything — no kit clone, no symlink, nothing to install.
//
// It asks two questions: which mode, and which language new tests should be written in.
// The language answer is pinned into the conventions file, so it survives regeneration even
// when the existing suite is in the other language — which is exactly the migration case.
//
// Usage:
//   node <kit>/init.js [<project-dir>] [--local | --team] [--ts | --js] [--hook]
//                      [--scaffold <Feature>] [--yes]
//
// With no mode flag on a terminal it asks; --ts / --js (or --language ts|js) answer the language
// question the same way. Non-interactive (CI, piped) it defaults to local and to whatever
// language the project's own tests are written in.
// Safe to re-run: every step is idempotent, and switching modes undoes the other one's ignore.

import { spawnSync } from "node:child_process";
import {
  cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = dirname(fileURLToPath(import.meta.url));
const SKILL_NAME = "playwright-authoring";
const SKILL_SOURCE = join(KIT, "skills", SKILL_NAME);
const SKILL_LINK = join(homedir(), ".claude", "skills", SKILL_NAME);
const CONVENTIONS = ".claude/playwright-conventions.md";
const LOCAL_SETTINGS = ".claude/settings.local.json";
const SHARED_SETTINGS = ".claude/settings.json";
const VENDOR_DIR = ".playwright-dialect";
const WORKFLOW = ".github/workflows/e2e-authoring-rules.yml";
const IGNORE_MARKER = "# playwright-dialect — generated locally, never committed";
const AUTHOR = "Awais Manzoor";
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
const scaffoldName = flag("scaffold") ? (flagValue("scaffold") ?? "Example") : null;
const languageValue = flagValue("language");
const languageFlag = flag("ts") ? "ts" : flag("js") ? "js" : languageValue;
const positional = argv.filter((a, i) => !a.startsWith("--") && !consumedIndexes.has(i));
const target = resolve(positional[0] ?? ".");

const done = [];
const notes = [];

const languageLabel = (language) => (language === "ts" ? "TypeScript" : "JavaScript");

let prompts = null;
/** Lines typed ahead of the question that will consume them. */
const typedAhead = [];
let awaitingAnswer = null;

/**
 * One readline interface for every question, reading the `line` event rather than calling
 * question() per prompt. Both details matter: readline consumes input the moment it arrives,
 * so a second answer pasted alongside the first — or supplied while the detector is running —
 * is otherwise emitted with no question pending, and silently dropped.
 */
function openPrompts() {
  if (prompts) return prompts;
  prompts = createInterface({ input: process.stdin, output: process.stdout });
  prompts.on("line", (line) => {
    if (awaitingAnswer) {
      const deliver = awaitingAnswer;
      awaitingAnswer = null;
      deliver(line);
    } else {
      typedAhead.push(line);
    }
  });
  // End of input with a question outstanding means "take the default", not "hang forever".
  prompts.on("close", () => {
    if (awaitingAnswer) {
      const deliver = awaitingAnswer;
      awaitingAnswer = null;
      deliver("");
    }
  });
  return prompts;
}

/** @param {string} question @returns {Promise<string>} */
async function ask(question) {
  openPrompts();
  process.stdout.write(question);
  const answer = typedAhead.length > 0
    ? /** @type {string} */ (typedAhead.shift())
    : await new Promise((r) => {
        awaitingAnswer = r;
      });
  console.log("");
  return answer;
}

/** Release stdin once the last question has been asked, so the process can exit. */
function closePrompts() {
  prompts?.close();
  prompts = null;
}

/** @returns {Promise<"local" | "team">} */
async function chooseMode() {
  if (flag("team")) return "team";
  if (flag("local") || flag("yes")) return "local";
  if (!process.stdin.isTTY) {
    notes.push("Not a terminal, so local mode was assumed. Pass --team to share the framework with the repo.");
    return "local";
  }
  console.log("How should this project use playwright-dialect?\n");
  console.log("  1) local  (default) — nothing enters the repo. Generated files are excluded");
  console.log("                        locally; your teammates see no diff.");
  console.log("  2) team             — the skill and checker are copied into the repo, the");
  console.log("                        dialect file is committed, and CI checks pull requests.");
  console.log("                        A teammate clones and has everything.\n");
  const answer = await ask("Choose [1/2] (default 1): ");
  return /^\s*(2|team|t)\s*$/i.test(answer) ? "team" : "local";
}

/**
 * The language for NEW files. The default is whatever the project already does, so the common
 * answer is just Enter — but a suite mid-migration needs to say otherwise, and that answer is
 * pinned into the conventions file rather than re-derived from the specs on every regeneration.
 * @param {{ language: "ts" | "js", languagePinned: boolean }} detected
 * @param {number} specCount
 * @returns {Promise<"ts" | "js">}
 */
async function chooseLanguage(detected, specCount) {
  if (languageFlag === "ts" || languageFlag === "js") return languageFlag;
  if (languageFlag) notes.push(`Ignored --language ${languageFlag}: expected ts or js.`);

  const evidence = detected.languagePinned
    ? `pinned to ${languageLabel(detected.language)} by an earlier run`
    : specCount > 0
      ? `this project's ${specCount} existing spec file(s) are ${languageLabel(detected.language)}`
      : "no tests to read, so this is a guess from the project layout";

  if (flag("yes") || !process.stdin.isTTY) {
    notes.push(`Language was not asked (non-interactive), so ${languageLabel(detected.language)} was used — ${evidence}. Re-run with --ts or --js to change it.`);
    return detected.language;
  }

  console.log("Which language should NEW tests be written in?\n");
  console.log("  1) TypeScript");
  console.log("  2) JavaScript\n");
  console.log(`  Detected: ${evidence}.\n`);
  const answer = await ask(`Choose [1/2] (default ${detected.language === "ts" ? "1" : "2"} — ${languageLabel(detected.language)}): `);
  const chosen = /^\s*(1|ts|typescript)\s*$/i.test(answer) ? "ts" : /^\s*(2|js|javascript)\s*$/i.test(answer) ? "js" : detected.language;
  if (chosen !== detected.language && specCount > 0) {
    notes.push(`You chose ${languageLabel(chosen)}, but the ${specCount} existing spec(s) are ${languageLabel(detected.language)}. New files will be ${languageLabel(chosen)}; the choice is recorded in ${CONVENTIONS} and survives regeneration.`);
  }
  return chosen;
}

// ---- skill availability ----------------------------------------------------
// A copy is the last resort, and it has to be recognisable as ours on the next run so it can be
// refreshed rather than mistaken for something the user put there by hand.
const COPY_MARKER = ".playwright-dialect-copy";

/**
 * Point ~/.claude/skills/<skill> at the kit. A symlink is the goal — it tracks the kit, so
 * `git pull` in the kit updates the skill. Windows only grants symlink rights to an elevated
 * shell or one with Developer Mode enabled, so fall back to a directory junction (no privilege
 * needed, same effect) and, failing that, to a copy that the next run refreshes.
 */
function linkSkillForMe() {
  mkdirSync(dirname(SKILL_LINK), { recursive: true });
  let current = null;
  let isCopy = false;
  try {
    current = lstatSync(SKILL_LINK).isSymbolicLink() ? resolve(dirname(SKILL_LINK), readlinkSync(SKILL_LINK)) : SKILL_LINK;
    isCopy = current === SKILL_LINK && existsSync(join(SKILL_LINK, COPY_MARKER));
  } catch {
    current = null;
  }
  if (current === SKILL_SOURCE) return done.push(`Skill already linked: ${SKILL_LINK}`);
  if (isCopy) return copySkillForMe("Refreshed");
  if (current !== null) {
    return notes.push(`${SKILL_LINK} already exists and points at ${current}. Leaving it alone — remove it and re-run if you meant to replace it.`);
  }

  try {
    symlinkSync(SKILL_SOURCE, SKILL_LINK, "dir");
    return done.push(`Linked the skill for you: ${SKILL_LINK} → ${SKILL_SOURCE}`);
  } catch (error) {
    // Only a permission refusal is worth working around; anything else is a real failure.
    if (!["EPERM", "EACCES", "ENOSYS"].includes(error.code)) throw error;
  }
  try {
    // A junction is Windows' unprivileged directory link. The type is ignored on POSIX, where
    // this second attempt simply fails the same way the first did and we fall through to a copy.
    symlinkSync(SKILL_SOURCE, SKILL_LINK, "junction");
    return done.push(`Linked the skill for you: ${SKILL_LINK} → ${SKILL_SOURCE} (junction — Windows refused a symlink)`);
  } catch (error) {
    notes.push(`Your account cannot create links here (${error.code}), so the skill was copied instead of linked. Enable Developer Mode on Windows, or run the shell as administrator, if you would rather have a link that tracks the kit.`);
  }
  copySkillForMe("Copied");
}

/** @param {"Copied" | "Refreshed"} verb */
function copySkillForMe(verb) {
  rmSync(SKILL_LINK, { recursive: true, force: true });
  cpSync(SKILL_SOURCE, SKILL_LINK, { recursive: true });
  writeFileSync(
    join(SKILL_LINK, COPY_MARKER),
    `Copied from ${SKILL_SOURCE} by init.js. Re-run init.js to refresh; delete this file to keep local edits.\n`,
    "utf8",
  );
  done.push(`${verb} the skill into ${SKILL_LINK} — a copy, so re-run init.js after updating the kit`);
}

function copySkillIntoProject() {
  const destination = join(target, ".claude", "skills", SKILL_NAME);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(SKILL_SOURCE, destination, { recursive: true });
  done.push(`Copied the skill into ${relative(target, destination)} — Claude Code loads project skills automatically`);
  if (existsSync(SKILL_LINK)) {
    notes.push(`You also have a personal copy at ${SKILL_LINK}. Two skills with one name is ambiguous — the project copy is the one this repo's contributors get, so consider removing the symlink while working here.`);
  }
}

/** Copy the checker in, self-contained, so CI and teammates need nothing else. */
function vendorChecker() {
  const destination = join(target, VENDOR_DIR);
  mkdirSync(join(destination, "lib"), { recursive: true });
  for (const file of ["lib/tokenize.js", "lib/rules.js", "lib/spec-pattern.js", "lib/walk.js", "check-specs.js"]) {
    cpSync(join(KIT, "checks", file), join(destination, file));
  }
  // pre-write.js reaches up into ../checks/lib in the kit; vendored, lib/ is a sibling.
  const hook = readFileSync(join(KIT, "hooks", "pre-write.js"), "utf8").replace(/\.\.\/checks\/lib\//g, "./lib/");
  writeFileSync(join(destination, "pre-write.js"), hook, "utf8");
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
      "A self-contained copy of the invariant checker, committed so CI and every teammate can run",
      "it without cloning anything. Do not edit these files here — change them in the kit and",
      "re-run `init.js <project> --team` to refresh the copy.",
      "",
      "    node .playwright-dialect/check-specs.js <paths>",
      "",
      `Copied from: ${KIT}`,
      "",
    ].join("\n"),
  );
  done.push(`Vendored the checker into ${VENDOR_DIR}/ — self-contained, no dependencies`);
}

// ---- dialect --------------------------------------------------------------
/**
 * Read the project WITHOUT writing anything, so the language question can state what is
 * actually there before the answer is committed to disk.
 * @returns {{ decisions: any, specFiles: number } | null}
 */
function peekConventions() {
  if (resolve(target) === KIT) {
    notes.push("Target is the kit itself, so conventions were not generated. Point init.js at a real project.");
    return null;
  }
  const json = spawnSync(process.execPath, [join(KIT, "checks", "detect-conventions.js"), target, "--json"], { encoding: "utf8" });
  if (json.status !== 0) {
    notes.push(`detect-conventions failed: ${(json.stderr || json.stdout || "").trim() || "unknown error"}`);
    return null;
  }
  try {
    return JSON.parse(json.stdout);
  } catch {
    notes.push("detect-conventions produced output that could not be parsed, so nothing was written.");
    return null;
  }
}

/** @param {"ts" | "js" | "auto"} language @returns {boolean} */
function writeConventions(language) {
  const result = spawnSync(
    process.execPath,
    [join(KIT, "checks", "detect-conventions.js"), target, "--language", language],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    notes.push(`detect-conventions failed: ${(result.stderr || result.stdout || "").trim() || "unknown error"}`);
    return false;
  }
  done.push(result.stdout.trim().replace(/^detect-conventions: wrote \S+/, `Read the project into ${CONVENTIONS}`));
  done.push(
    language === "auto"
      ? `Cleared the language pin — new files follow whatever the suite uses, re-read on every run (${CONVENTIONS})`
      : `Pinned ${languageLabel(language)} for new files — recorded in ${CONVENTIONS}, so regenerating keeps it`,
  );
  return true;
}

// ---- enforcement ----------------------------------------------------------
/** @param {"local" | "team"} mode */
function wireHook(mode) {
  if (!flag("hook") && mode === "local") return;
  const shared = mode === "team";
  const settingsPath = join(target, shared ? SHARED_SETTINGS : LOCAL_SETTINGS);
  const command = shared ? `node ${VENDOR_DIR}/pre-write.js` : `node ${join(KIT, "hooks", "pre-write.js")}`;
  let settings = {};
  if (existsSync(settingsPath)) {
    try {
      settings = JSON.parse(readFileSync(settingsPath, "utf8"));
    } catch {
      notes.push(`${relative(target, settingsPath)} is not valid JSON, so the hook was not wired. Fix or delete it and re-run.`);
      return;
    }
  }
  settings.hooks ??= {};
  settings.hooks.PreToolUse ??= [];
  const already = settings.hooks.PreToolUse.some((entry) =>
    (entry?.hooks ?? []).some((h) => typeof h?.command === "string" && h.command.includes("pre-write.js")),
  );
  if (already) return done.push(`Hook already wired in ${shared ? SHARED_SETTINGS : LOCAL_SETTINGS}`);
  settings.hooks.PreToolUse.push({ matcher: "Write|Edit|MultiEdit", hooks: [{ type: "command", command }] });
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  done.push(`Wired the pre-write hook into ${shared ? SHARED_SETTINGS : LOCAL_SETTINGS} — violations are refused before a file is written`);
}

/** @param {Record<string, any>} decisions */
function writeWorkflow(decisions) {
  const paths = [decisions?.specDir, decisions?.pageObjectDir].filter(Boolean);
  const checkTargets = paths.length ? paths.join(" ") : ".";
  const file = join(target, WORKFLOW);
  if (existsSync(file)) return done.push(`Workflow already present: ${WORKFLOW}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `name: E2E authoring rules

# Added by playwright-dialect (team mode). Runs the vendored checker in .playwright-dialect/,
# so this needs nothing installed and no access to the kit.
on:
  pull_request:
    paths:
      - "${checkTargets.split(" ")[0]}/**"
      - ".playwright-dialect/**"
  push:
    branches: [main, master]

jobs:
  invariants:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Playwright authoring invariants
        run: node .playwright-dialect/check-specs.js ${checkTargets}
`,
    "utf8",
  );
  done.push(`Added ${WORKFLOW} — pull requests are checked against the invariants`);
}

// ---- generated files: local-only, or committed ----------------------------
/** @param {"local" | "team"} mode */
function manageIgnore(mode) {
  const gitDir = join(target, ".git");
  if (!existsSync(gitDir)) {
    return notes.push("Not a git repository, so nothing was ignored or committed — the generated files are simply local.");
  }
  const excludeFile = join(gitDir, "info", "exclude");
  const entries = [CONVENTIONS, LOCAL_SETTINGS];
  const existing = existsSync(excludeFile) ? readFileSync(excludeFile, "utf8") : "";

  if (mode === "team") {
    // Team mode means these files are the shared artefact. Undo any earlier local run.
    if (!existing.includes(IGNORE_MARKER)) {
      return done.push("Generated files are committable — nothing is ignored in team mode");
    }
    const kept = existing.split("\n").filter((line) => line.trim() !== IGNORE_MARKER && !entries.includes(line.trim()));
    writeFileSync(excludeFile, kept.join("\n"), "utf8");
    return done.push("Removed the local-only ignore from .git/info/exclude — these files are now meant to be committed");
  }

  const file = flag("gitignore") ? join(target, ".gitignore") : excludeFile;
  // Read whichever file is about to be written. Falling back to the exclude file's contents
  // here copied git's default boilerplate into a project's fresh .gitignore.
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  const missing = entries.filter((entry) => !current.split("\n").some((line) => line.trim() === entry));
  if (missing.length === 0) return done.push(`Already ignored in ${relative(target, file) || file}`);
  mkdirSync(dirname(file), { recursive: true });
  const separator = current.length === 0 || current.endsWith("\n") ? "" : "\n";
  const block = current.includes(IGNORE_MARKER) ? missing : [IGNORE_MARKER, ...missing];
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
    [join(KIT, "checks", "scaffold.js"), target, scaffoldName, "--write", "--language", language],
    { encoding: "utf8" },
  );
  const output = (result.stdout || "").trim();
  if (result.status !== 0) return notes.push(`scaffold failed: ${(result.stderr || output).trim()}`);
  for (const line of output.split("\n").filter((l) => /wrote:|skipped/.test(l))) done.push(line.trim());
}

/** Sign-off, printed only after a run that actually installed something. */
function banner() {
  // Emit escape codes only where something will render them: piping into a file or a grep,
  // or a NO_COLOR environment, should get clean text.
  const colour = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== "dumb";
  const paint = (code, text) => (colour ? `\u001b[${code}m${text}\u001b[0m` : text);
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
      const cells = row.split("|").map((c) => c.trim()).filter(Boolean);
      if (cells.length !== 2 || cells[0] === "Question" || cells[0].startsWith("---")) continue;
      console.log(`  ${cells[0]}: ${cells[1].replace(/\*\*/g, "")}`);
    }
  }
  if (/\*\*0 spec file\(s\)\*\*/.test(text)) {
    console.log("\n  No tests found, so there was no dialect to read. Either decide the conventions up");
    console.log(`  front by copying ${join(KIT, "templates", "playwright-conventions-stub.md")}`);
    console.log(`  over ${CONVENTIONS}, or re-run with --scaffold <Feature> to generate a first test.`);
  }
}

const mode = await chooseMode();
console.log(`playwright-dialect init — ${mode} mode\n  kit:     ${KIT}\n  project: ${target}\n`);

// The kit sitting inside the project is almost always an accident — a shell that did not expand
// `~` when cloning, leaving a literal `~` directory here. It matters because the detector reads
// every spec under the project, and the kit's own example specs would then be read as yours.
if (KIT.startsWith(`${target}${sep}`)) {
  notes.push(`The kit is inside the project (${relative(target, KIT)}). Move it somewhere outside this repo and re-run, otherwise the kit's example specs are read as this project's tests. A literal "~" directory usually means a shell that did not expand the tilde — clone with an explicit path such as C:\\Users\\<you>\\dev\\playwright-dialect.`);
}

if (mode === "local" && !flag("no-link")) linkSkillForMe();
else if (mode === "local") notes.push("Skipped the symlink step (--no-link).");

// `--language auto` is not an answer to the question — it discards any earlier pin and goes
// back to matching the suite, so there is nothing to ask.
const unpin = languageFlag === "auto";
const detected = peekConventions();
const language = detected === null ? null : unpin ? "auto" : await chooseLanguage(detected.decisions, detected.specFiles);
closePrompts(); // No more questions past this point, on any path.

let decisions = null;
if (detected !== null && writeConventions(language)) {
  decisions = detected.decisions;
  if (mode === "team") {
    copySkillIntoProject();
    vendorChecker();
    writeWorkflow(decisions);
  }
  wireHook(mode);
  scaffold(language);
  manageIgnore(mode);
}

for (const line of done) console.log(`✓ ${line}`);
for (const line of notes) console.log(`! ${line}`);
if (decisions !== null) summarise();

if (decisions !== null) {
  console.log(`\nOpen ${CONVENTIONS} and correct anything the pattern matcher got wrong — the counts`);
  console.log("beside each row show how much evidence there was. Then just ask for a test.\n");
  if (mode === "team") {
    console.log("Commit these to share the framework with the repo:");
    console.log(`  git add ${CONVENTIONS} ${VENDOR_DIR} ${WORKFLOW} .claude/skills .claude/settings.json`);
  } else {
    console.log(`Check a test before calling it done:\n  node ${join(KIT, "checks", "check-specs.js")} <path>`);
  }
  // Last thing on screen, and only on success — "enjoy" over a failed install reads badly.
  banner();
}
