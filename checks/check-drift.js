#!/usr/bin/env node
// Drift lints for the kit itself. Docs, rules, fixtures and scripts describe each other; this
// fails when one of them moves and the others don't.
//
// Usage: node checks/check-drift.js
// Exit 0 = consistent, 1 = drift found.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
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
for (const doc of ["README.md", join("skills", "playwright-authoring", "SKILL.md")]) {
  const text = read(doc);
  for (const [, script] of text.matchAll(/(?:checks|hooks)\/([\w-]+\.js)/g)) {
    const folder = text.includes(`hooks/${script}`) && !text.includes(`checks/${script}`) ? "hooks" : "checks";
    if (!existsSync(join(KIT, folder, script))) fail(`${doc} references ${folder}/${script}, which does not exist.`);
  }
}

// ---- 7. team mode vendors a hardcoded file list; it must still exist ---------
const initSource = read("init.js");
const vendorList = initSource.match(/for \(const file of \[([^\]]+)\]\) \{\s*cpSync\(join\(KIT, "checks"/);
if (vendorList === null) {
  fail("init.js no longer has a recognisable vendor file list — check-drift can no longer verify team mode copies real files.");
} else {
  for (const [, file] of vendorList[1].matchAll(/"([^"]+)"/g)) {
    if (!existsSync(join(KIT, "checks", file))) fail(`init.js vendors checks/${file} in team mode, but that file does not exist — team mode would produce a broken copy.`);
  }
}
for (const [, hookFile] of initSource.matchAll(/join\(KIT, "hooks", "([\w.-]+)"\)/g)) {
  if (!existsSync(join(KIT, "hooks", hookFile))) fail(`init.js references hooks/${hookFile}, which does not exist.`);
}

// ---- 8. one module system, one extension ------------------------------------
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
  console.log(`check-drift: consistent (${RULE_IDS.length} rules, ${referenceFiles.length} references, ${adapterFiles.length} adapters, ${skillCount} invariants)`);
  process.exit(0);
}
console.error(`check-drift: ${problems.length} problem(s)\n`);
for (const problem of problems) console.error(`  ${problem}`);
process.exit(1);
