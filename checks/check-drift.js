#!/usr/bin/env node
// Drift lints for the kit itself. Docs, rules, fixtures and scripts describe each other; this
// fails when one of them moves and the others don't.
//
// Usage: node checks/check-drift.js
// Exit 0 = consistent, 1 = drift found.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { RULE_IDS } from "./lib/rules.js";
import { walk } from "./lib/walk.js";

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Markdown and YAML are not code, so `walk` skips them — drift lives in them just the same. */
function docFiles(dir = KIT, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (["node_modules", ".git"].includes(entry.name)) continue;
      docFiles(join(dir, entry.name), acc);
    } else if (/\.(md|ya?ml|json)$/.test(entry.name)) {
      acc.push(join(dir, entry.name));
    }
  }
  return acc;
}
const read = (...parts) => readFileSync(join(KIT, ...parts), "utf8");
const problems = [];
const fail = (message) => problems.push(message);

const skill = read("skills", "playwright-authoring", "SKILL.md");
const proveFlow = read("skills", "prove-flow", "SKILL.md");
const agentFiles = readdirSync(join(KIT, "agents"));
const readme = read("README.md");
const rulesSource = read("checks", "lib", "rules.js");
const pkg = JSON.parse(read("package.json"));

// ---- 1. rules the engine emits vs the registry the fixture verifier trusts ----
const emitted = new Set([...rulesSource.matchAll(/add\(\s*[^,]+,\s*"([\w-]+)"/g)].map((m) => m[1]));
for (const rule of emitted) {
  if (!RULE_IDS.includes(rule)) fail(`rules.js emits "${rule}" but it is missing from RULE_IDS, so check-violations cannot require a fixture for it.`);
}
for (const rule of RULE_IDS) {
  if (!emitted.has(rule)) fail(`RULE_IDS lists "${rule}" but no rule emits it. Remove it, or the coverage check passes on a rule that cannot fire.`);
}

if (!readme.includes(`rules-${RULE_IDS.length}%20enforced`)) fail(`the README badge does not say ${RULE_IDS.length} rules, which is what rules.js enforces.`);

// ---- 2. every reference file is linked from SKILL.md, and vice versa ----------
const referenceDir = join(KIT, "skills", "playwright-authoring", "references");
const referenceFiles = readdirSync(referenceDir);
const linkedReferences = new Set([...skill.matchAll(/references\/([\w.-]+\.(?:md|js|ts))/g)].map((m) => m[1]));
for (const file of referenceFiles) {
  if (!linkedReferences.has(file)) fail(`references/${file} exists but SKILL.md never points at it — an agent will not load it.`);
}
for (const file of linkedReferences) {
  if (!referenceFiles.includes(file)) fail(`SKILL.md points at references/${file}, which does not exist.`);
}

// ---- 3. adapters listed in the README exist, and every adapter is listed ------
const adapterFiles = readdirSync(join(KIT, "adapters"));
const expandBraces = (text) =>
  text.replace(/adapters\/\{([^}]+)\}\.md/g, (_, inner) => inner.split(",").map((n) => `adapters/${n.trim()}.md`).join(" "));
const listedAdapters = new Set([...expandBraces(readme).matchAll(/adapters\/([\w.-]+\.md)/g)].map((m) => m[1]));
for (const file of adapterFiles) {
  if (!listedAdapters.has(file)) fail(`adapters/${file} exists but the README does not list it.`);
}
for (const file of listedAdapters) {
  if (!adapterFiles.includes(file)) fail(`README lists adapters/${file}, which does not exist.`);
}

// ---- 4. the invariants are numbered the same in both documents ---------------
const countInvariants = (text, heading) => {
  const section = text.split(heading)[1];
  if (section === undefined) return null;
  return (section.split(/\n## /)[0].match(/^\d+\. \*\*/gm) ?? []).length;
};
const skillCount = countInvariants(skill, "## Invariants");
const readmeCount = countInvariants(readme, "## The invariants");
if (skillCount === null) fail("SKILL.md has no `## Invariants` section.");
else if (readmeCount === null) fail("README.md has no `## The invariants` section.");
else if (skillCount !== readmeCount) fail(`SKILL.md lists ${skillCount} invariants, README lists ${readmeCount}. A reader following one will be given a different rulebook.`);

// ---- 5. references citing an invariant number that does not exist ------------
for (const file of referenceFiles.filter((f) => f.endsWith(".md"))) {
  const text = readFileSync(join(referenceDir, file), "utf8");
  for (const [, cited] of text.matchAll(/invariants?\s+(\d)/gi)) {
    if (skillCount !== null && Number(cited) > skillCount) fail(`references/${file} cites invariant ${cited}, but SKILL.md only defines ${skillCount}.`);
  }
}

// ---- 6. package scripts and docs point at files that exist ------------------
for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
  for (const [, script] of command.matchAll(/node\s+([\w./-]+\.js)/g)) {
    if (!existsSync(join(KIT, script))) fail(`package.json script "${name}" runs ${script}, which does not exist.`);
  }
}
const instructions = [join("skills", "playwright-authoring", "SKILL.md"), join("skills", "prove-flow", "SKILL.md"), ...agentFiles.map((file) => join("agents", file))];
const verifier = read("checks", "verify-flow.js");
for (const doc of ["README.md", "AGENTS.md", join("templates", "flow-contract.md"), ...instructions]) {
  const text = read(doc);
  for (const [, options] of text.matchAll(/verify-flow\.js([^\n`]*)/g)) {
    for (const [option] of options.split("#")[0].matchAll(/--[a-z][\w-]*/g)) {
      if (option !== "--project" && !verifier.includes(`"${option}"`)) fail(`${doc} runs verify-flow.js with ${option}, which it does not know.`);
    }
  }
  for (const [, script] of text.matchAll(/(?:checks|hooks)\/([\w-]+\.js)/g)) {
    const folder = text.includes(`hooks/${script}`) && !text.includes(`checks/${script}`) ? "hooks" : "checks";
    if (!existsSync(join(KIT, folder, script))) fail(`${doc} references ${folder}/${script}, which does not exist.`);
  }
}

// An agent runs the install command exactly as it is written, so an option nobody knows is a failed install.
const installer = read("init.js");
for (const doc of ["README.md", "AGENTS.md"]) {
  for (const [, options] of read(doc).matchAll(/npx (?:--yes )?github:[\w./-]+([^\n`]*)/g)) {
    for (const [, option] of options.matchAll(/--([a-z][\w-]*)/g)) {
      if (!installer.includes(`flag("${option}")`)) fail(`${doc} installs with --${option}, which init.js does not know.`);
    }
  }
}
for (const name of agentFiles.map((file) => file.replace(/\.md$/, ""))) if (!read("AGENTS.md").includes(`\`${name}\``)) fail(`AGENTS.md does not say what ${name} is for.`);

for (const path of [...instructions, "AGENTS.md", "init.js"]) if (!/never commit(?:,| or) push/i.test(read(path))) fail(`${path} does not say that nothing is committed or pushed before the user's review.`);

// A model that is named in one place only is one that somebody forgets to replace.
for (const file of agentFiles) {
  const name = file.replace(/\.md$/, "");
  const [, model] = /^model: (\S+)$/m.exec(read("agents", file)) ?? [];
  const [, others = ""] = new RegExp(`"${name}": \\{([\\s\\S]*?)\\n  \\}`).exec(installer) ?? [];
  const row = readme.replace(/ +/g, " ").split("\n").find((line) => line.startsWith(`| \`${name}\` |`) && line.includes("`opus`") !== line.includes("`sonnet`")) ?? "";
  for (const wanted of [model, ...[...others.matchAll(/model: \[?"([^"]+)"/g)].map((m) => m[1])]) if (!wanted || !row.includes(`\`${wanted}\``)) fail(`${name} runs on ${wanted}, but the README's table of models does not say so.`);
}

// ---- 7. the workflow and its agents know each other ---------------------------------------
// Asking for tests in plain words has to be enough to start the agents.
if (/^disable-model-invocation:\s*true/m.test(proveFlow)) fail("prove-flow only starts when typed, but the README says that asking for tests starts it.");
for (const file of agentFiles) {
  const name = file.replace(/\.md$/, "");
  const [, frontmatter = ""] = /^---\n([\s\S]*?)\n---\n/.exec(read("agents", file)) ?? [];
  if (!frontmatter.includes(`name: ${name}\n`) || !/^description: \S/m.test(frontmatter)) fail(`agents/${file} needs a name of "${name}" and a description, or Claude Code skips it without a word.`);
  if (!proveFlow.includes(`\`${name}\``)) fail(`agents/${file} exists but prove-flow never starts it.`);
  if (!readme.includes(`\`${name}\``)) fail(`agents/${file} exists but the README does not say what it is for.`);
}
for (const [, name] of proveFlow.matchAll(/`(flow-[a-z]+)`/g)) {
  if (!agentFiles.includes(`${name}.md`)) fail(`prove-flow starts ${name}, but agents/${name}.md does not exist.`);
}

// ---- 8. team mode copies a hardcoded file list; it must exist and be complete ---------
const vendored = [...(read("init.js").match(/const VENDORED = \[([^\]]+)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
if (vendored.length === 0) fail("init.js no longer has a recognisable VENDORED list — check-drift can no longer verify team mode copies real files.");
for (const path of vendored) {
  if (!existsSync(join(KIT, path))) {
    fail(`init.js vendors ${path} in team mode, but it does not exist — team mode would produce a broken copy.`);
    continue;
  }
  if (!path.endsWith(".js")) continue;
  for (const [, imported] of read(path).matchAll(/(?:\bfrom\s+|new URL\()"(\.[^"]+)"/g)) {
    const needed = posix.join(posix.dirname(path), imported);
    if (!vendored.includes(needed)) fail(`init.js vendors ${path} in team mode but not ${needed}, which it imports — the copy would not start.`);
  }
}

for (const doc of instructions) {
  for (const [, path] of read(doc).matchAll(/<kit>\/([\w/.-]+\.(?:js|md))/g)) {
    if (!vendored.some((entry) => path === entry || path.startsWith(`${entry}/`))) fail(`${doc} points at <kit>/${path}, which init.js does not copy in team mode.`);
  }
}

// ---- 9. one module system, one extension ------------------------------------
// Both the files themselves and every reference to them: a doc telling a reader to run
// `check-specs.mjs` is as broken as the rename that left it behind.
const MENTION_EXEMPT = new Set([join(KIT, "templates", "kit-ci.yml"), join(KIT, "checks", "check-drift.js")]);
for (const file of walk(KIT)) {
  if (file.endsWith(".mjs")) fail(`${file} still uses .mjs — the kit standardised on .js with "type": "module".`);
}
for (const file of [...walk(KIT), ...docFiles()]) {
  if (MENTION_EXEMPT.has(file)) continue;
  const text = readFileSync(file, "utf8");
  const mention = text.match(/[\w-]+\.mjs/);
  if (mention) fail(`${file} still refers to ${mention[0]}, which no longer exists.`);
}
if (pkg.type !== "module") fail('package.json must declare "type": "module", or the .js scripts cannot use import.');

if (problems.length === 0) {
  console.log(`check-drift: consistent (${RULE_IDS.length} rules, ${referenceFiles.length} references, ${adapterFiles.length} adapters, ${agentFiles.length} agents, ${skillCount} invariants)`);
  process.exit(0);
}
console.error(`check-drift: ${problems.length} problem(s)\n`);
for (const problem of problems) console.error(`  ${problem}`);
process.exit(1);
