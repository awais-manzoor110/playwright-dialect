#!/usr/bin/env node
// Enforces the playwright-authoring INVARIANTS. It never checks dialect (method suffixes,
// hooks, fixtures, tags, id format) — that belongs to the project and is reported by
// checks/detect-conventions.js instead.
//
// Usage:
//   node checks/check-specs.js [<file-or-dir> ...]   # default: cwd, recursive
//   node checks/check-specs.js --json                # machine-readable, for hooks and CI
//   node checks/check-specs.js --quiet               # errors only
//
// Exit 0 = no errors (warnings alone do not fail), 1 = errors found.

import { readFileSync } from "node:fs";
import { analyse, classify } from "./lib/rules.js";
import { matcherFor } from "./lib/spec-pattern.js";
import { walk } from "./lib/walk.js";

const argv = process.argv.slice(2);
const asJson = argv.includes("--json");
const quiet = argv.includes("--quiet");
const roots = argv.filter((a) => !a.startsWith("--"));

const targets = roots.length ? roots : ["."];
const files = targets.flatMap((root) => walk(root));
// One config lookup for the run, from the first target — a single invocation is always scoped
// to one project. Falls back to the default infixes when the project declares no testMatch.
const { isSpec } = matcherFor(targets[0]);
let specs = 0;
let pageObjects = 0;
/** @type {{file:string,line:number,rule:string,severity:string,message:string}[]} */
let findings = [];

for (const file of files) {
  const source = readFileSync(file, "utf8");
  const kind = classify(file, source, isSpec);
  if (kind === null) continue;
  if (kind === "spec") specs += 1;
  else pageObjects += 1;
  findings = findings.concat(analyse({ filePath: file, source, kind }));
}

const errors = findings.filter((f) => f.severity === "error");
const warnings = findings.filter((f) => f.severity === "warning");
const shown = quiet ? errors : [...errors, ...warnings];

if (asJson) {
  console.log(JSON.stringify({ checked: { specs, pageObjects }, findings: shown }, null, 2));
} else if (shown.length === 0) {
  console.log(`check-specs: clean (${specs} spec(s), ${pageObjects} page object(s) checked)`);
} else {
  const out = errors.length ? console.error : console.log;
  out(`check-specs: ${errors.length} error(s), ${warnings.length} warning(s) — ${specs} spec(s), ${pageObjects} page object(s) checked\n`);
  for (const f of shown) out(`${f.file}:${f.line}  [${f.severity}: ${f.rule}]\n  ${f.message}\n`);
}

process.exit(errors.length ? 1 : 0);
