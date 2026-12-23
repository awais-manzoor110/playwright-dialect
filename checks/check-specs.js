#!/usr/bin/env node
// Enforces the playwright-authoring INVARIANTS. It never checks dialect (method suffixes,
// hooks, fixtures, tags, id format) — that belongs to the project and is reported by
// checks/detect-conventions.js instead.
//
// Usage:
//   node checks/check-specs.js [<file-or-dir> ...]   # default: cwd, recursive
//   node checks/check-specs.js --json                # machine-readable, for hooks and CI
//   node checks/check-specs.js --quiet               # errors only
//   node checks/check-specs.js --since main          # only what this branch added, for old suites
//
// Exit 0 = no errors (warnings alone do not fail), 1 = errors found, 2 = nothing was checked: a path
// that does not exist, one without a spec or page object in it, or a ref git does not know.

import { existsSync, readFileSync } from "node:fs";
import { baseline } from "./lib/baseline.js";
import { analyse, classify, newFindings } from "./lib/rules.js";
import { matcherFor } from "./lib/spec-pattern.js";
import { walk } from "./lib/walk.js";

const argv = process.argv.slice(2);
const asJson = argv.includes("--json");
const quiet = argv.includes("--quiet");
const sinceAt = argv.indexOf("--since");
const roots = argv.filter((a, i) => !a.startsWith("--") && (sinceAt === -1 || i !== sinceAt + 1));

/** @param {string} reason @returns {never} */
function nothingChecked(reason) {
  console.error(`check-specs: nothing was checked — ${reason}`);
  process.exit(2);
}

const targets = roots.length ? roots : ["."];
const missing = targets.filter((root) => !existsSync(root));
if (missing.length) nothingChecked(`no such path: ${missing.join(", ")}`);
const since = sinceAt === -1 ? null : (argv[sinceAt + 1] ?? "");
const earlier = since === null ? null : baseline(process.cwd(), since);
if (since !== null && !earlier?.commit) nothingChecked(`git cannot compare with "${since}". In CI, check out enough history for it`);

const files = [...new Set(targets.flatMap((root) => walk(root)))];
// One config lookup for the run, from the first target — a single invocation is always scoped
// to one project. Falls back to the default infixes when the project declares no testMatch.
const { isSpec } = matcherFor(targets[0]);
let specs = 0;
let pageObjects = 0;
/** @type {ReturnType<typeof analyse>} */
let findings = [];

for (const file of files) {
  const source = readFileSync(file, "utf8");
  const kind = classify(file, source, isSpec);
  if (kind === null) continue;
  if (kind === "spec") specs += 1;
  else pageObjects += 1;
  const found = analyse({ filePath: file, source, kind });
  findings = findings.concat(earlier && found.length ? newFindings(analyse({ filePath: file, source: earlier.before(file), kind }), found) : found);
}
if (specs + pageObjects === 0) nothingChecked(`no spec or page object in ${targets.join(", ")}`);

const errors = findings.filter((f) => f.severity === "error");
const warnings = findings.filter((f) => f.severity === "warning");
const shown = quiet ? errors : [...errors, ...warnings];

if (asJson) {
  console.log(JSON.stringify({ checked: { specs, pageObjects }, findings: shown.map(({ text, ...finding }) => finding) }, null, 2));
} else if (shown.length === 0) {
  console.log(`check-specs: clean (${specs} spec(s), ${pageObjects} page object(s) checked${since === null ? "" : `, against ${since}`})`);
} else {
  const out = errors.length ? console.error : console.log;
  out(`check-specs: ${errors.length} error(s), ${warnings.length} warning(s)${since === null ? "" : ` since ${since}`} — ${specs} spec(s), ${pageObjects} page object(s) checked\n`);
  for (const f of shown) out(`${f.file}:${f.line}  [${f.severity}: ${f.rule}]\n  ${f.message}\n`);
}

process.exit(errors.length ? 1 : 0);
