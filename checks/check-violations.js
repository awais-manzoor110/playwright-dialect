#!/usr/bin/env node
// Verifies the known-bad fixture against its own annotations: every `// expect: <rule[, rule]>`
// line must produce exactly those rules, every `// expect: none` line must stay silent, and
// every rule the engine can emit must be exercised somewhere.
//
// This is the test suite for the rules. A rule that stops firing, starts over-firing, or is
// added without a fixture line all fail here.
//
// Usage: node checks/check-violations.js [<fixture-dir>]   (default: examples/violations)

import { readFileSync } from "node:fs";
import { RULE_IDS, analyse, classify } from "./lib/rules.js";
import { walk } from "./lib/walk.js";

const root = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "examples/violations";
const ANNOTATION = /\/\/\s*expect:\s*(.+?)\s*$/;

/** @type {string[]} */
const problems = [];
const covered = new Set();
let annotatedLines = 0;

for (const file of walk(root)) {
  const source = readFileSync(file, "utf8");
  const kind = classify(file, source);
  if (kind === null) {
    problems.push(`${file}: not recognised as a spec or page object, so nothing was checked`);
    continue;
  }

  /** @type {Map<number, Set<string>>} */
  const expected = new Map();
  source.split("\n").forEach((line, i) => {
    // Only trailing annotations on real code count — this file's own prose describes the
    // annotation format, and a comment-only line must not be read as one.
    if (line.trim().startsWith("//") || line.trim().startsWith("*")) return;
    const match = line.match(ANNOTATION);
    if (!match) return;
    annotatedLines += 1;
    const rules = match[1] === "none" ? [] : match[1].split(",").map((r) => r.trim()).filter(Boolean);
    expected.set(i + 1, new Set(rules));
    for (const rule of rules) {
      if (!RULE_IDS.includes(rule)) problems.push(`${file}:${i + 1}: annotation names an unknown rule "${rule}"`);
      covered.add(rule);
    }
  });

  /** @type {Map<number, Set<string>>} */
  const actual = new Map();
  for (const finding of analyse({ filePath: file, source, kind })) {
    if (!actual.has(finding.line)) actual.set(finding.line, new Set());
    actual.get(finding.line).add(finding.rule);
    if (!RULE_IDS.includes(finding.rule)) problems.push(`${file}:${finding.line}: engine emitted "${finding.rule}", which is missing from RULE_IDS`);
  }

  for (const [line, want] of expected) {
    const got = actual.get(line) ?? new Set();
    const missing = [...want].filter((r) => !got.has(r));
    const extra = [...got].filter((r) => !want.has(r));
    if (missing.length) problems.push(`${file}:${line}: expected ${missing.join(", ")} — nothing reported. The rule stopped firing.`);
    if (extra.length) problems.push(`${file}:${line}: reported ${extra.join(", ")} but the line is not annotated for it. Either the rule over-fires, or the annotation is stale.`);
  }
  for (const [line, got] of actual) {
    if (!expected.has(line)) problems.push(`${file}:${line}: reported ${[...got].join(", ")} on a line with no "// expect:" annotation.`);
  }
}

const uncovered = RULE_IDS.filter((rule) => !covered.has(rule));
if (uncovered.length) problems.push(`no fixture line exercises: ${uncovered.join(", ")} — add one to ${root} so the rule cannot die unnoticed.`);

if (problems.length === 0) {
  console.log(`check-violations: ok (${annotatedLines} annotated line(s), ${RULE_IDS.length} rule(s), all covered)`);
  process.exit(0);
}
console.error(`check-violations: ${problems.length} problem(s)\n`);
for (const problem of problems) console.error(`  ${problem}`);
process.exit(1);
