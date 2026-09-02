#!/usr/bin/env node
// Proves the generator cannot emit code that violates the invariants — in either language,
// including when the setup-time language choice contradicts what the suite already uses.
// It scaffolds into throwaway directories, then runs the rules over what came out.
//
// Usage: node checks/check-scaffold.js

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyse, classify } from "./lib/rules.js";
import { walk } from "./lib/walk.js";

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
const problems = [];

/** Seed a throwaway project that looks like a real one in `language`. */
function seedProject(language) {
  const root = mkdtempSync(join(tmpdir(), `playwright-dialect-${language}-`));
  // Bias detection the way a real project would: a tsconfig and a TS spec make it a TS project.
  mkdirSync(join(root, "tests"), { recursive: true });
  if (language === "ts") {
    writeFileSync(join(root, "tsconfig.json"), '{ "compilerOptions": { "strict": true } }\n');
    writeFileSync(join(root, "tests", "seed.spec.ts"), 'import { test } from "@playwright/test";\ntest("seed", async () => {});\n');
  } else {
    writeFileSync(join(root, "tests", "seed.spec.js"), 'import { test } from "@playwright/test";\ntest("seed", async () => {});\n');
  }
  return root;
}

/**
 * Check the two files the scaffolder wrote: right language, and clean under the rules.
 * @param {string} root @param {"js" | "ts"} expected @param {string} label
 */
function assertGenerated(root, expected, label) {
  let generated = 0;
  for (const file of walk(root)) {
    if (file.includes("seed.spec")) continue;
    const source = readFileSync(file, "utf8");
    const kind = classify(file, source);
    if (kind === null) continue;
    generated += 1;
    if (!file.endsWith(expected === "ts" ? ".ts" : ".js")) {
      problems.push(`${label}: generated ${file}, which is not ${expected.toUpperCase()}`);
    }
    for (const finding of analyse({ filePath: file, source, kind })) {
      problems.push(`${label}: generated code violates its own rules — ${file}:${finding.line} [${finding.rule}]`);
    }
  }
  if (generated !== 2) problems.push(`${label}: expected a spec and a page object, got ${generated} recognised file(s)`);
}

/**
 * @param {"js" | "ts"} language the language the seeded project's own specs use
 * @param {"js" | "ts" | null} [override] a setup-time choice that contradicts it
 */
function scaffoldInto(language, override = null) {
  const expected = override ?? language;
  const label = override ? `${language} project, ${override} chosen` : language;
  const root = seedProject(language);
  const args = [join(KIT, "checks", "scaffold.js"), root, "Orders", "--write"];
  if (override) args.push("--language", override);
  const result = spawnSync(process.execPath, args, { encoding: "utf8" });
  if (result.status !== 0) {
    problems.push(`${label}: scaffold failed — ${(result.stderr || result.stdout).trim()}`);
  } else {
    assertGenerated(root, expected, label);
  }
  rmSync(root, { recursive: true, force: true });
}

/**
 * The point of pinning: a choice made once at setup keeps applying to every later run, with no
 * flag repeated. Detect with --language, then scaffold with NO language argument at all.
 * @param {"js" | "ts"} language @param {"js" | "ts"} pin
 */
function pinSurvives(language, pin) {
  const label = `${language} project, ${pin} pinned`;
  const root = seedProject(language);
  const detect = spawnSync(process.execPath, [join(KIT, "checks", "detect-conventions.js"), root, "--language", pin], { encoding: "utf8" });
  if (detect.status !== 0) {
    problems.push(`${label}: detect-conventions failed — ${(detect.stderr || detect.stdout).trim()}`);
    rmSync(root, { recursive: true, force: true });
    return;
  }
  const result = spawnSync(process.execPath, [join(KIT, "checks", "scaffold.js"), root, "Orders", "--write"], { encoding: "utf8" });
  if (result.status !== 0) {
    problems.push(`${label}: scaffold failed — ${(result.stderr || result.stdout).trim()}`);
  } else {
    assertGenerated(root, pin, label);
  }
  rmSync(root, { recursive: true, force: true });
}

scaffoldInto("js");
scaffoldInto("ts");
scaffoldInto("js", "ts");
scaffoldInto("ts", "js");
pinSurvives("js", "ts");
pinSurvives("ts", "js");

if (problems.length === 0) {
  console.log("check-scaffold: ok (js and ts output pass the invariants, detected or chosen, and the choice survives a re-run)");
  process.exit(0);
}
console.error(`check-scaffold: ${problems.length} problem(s)\n`);
for (const problem of problems) console.error(`  ${problem}`);
process.exit(1);
