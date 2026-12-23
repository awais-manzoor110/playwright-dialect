#!/usr/bin/env node
// Proves the generator cannot emit code that violates the invariants — in either language,
// including when the setup-time language choice contradicts what the suite already uses.
// It scaffolds into throwaway directories, then runs the rules over what came out.
//
// Usage: node checks/check-scaffold.js

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** A suite that locates by role gets a page object that does, not a new attribute to maintain. */
function followsRoles() {
  const label = "role-based project";
  const root = seedProject("ts");
  writeFileSync(join(root, "tests", "seed.spec.ts"), 'import { test } from "@playwright/test";\ntest("seed", async ({ page }) => { await page.getByRole("button", { name: "Save" }).click(); });\n');
  spawnSync(process.execPath, [join(KIT, "checks", "scaffold.js"), root, "Orders", "--write"], { encoding: "utf8" });
  assertGenerated(root, "ts", label);
  const generated = walk(root).filter((file) => !file.includes("seed.spec")).map((file) => readFileSync(file, "utf8")).join("\n");
  if (!generated.includes("getByRole(") || /\.locator\(/.test(generated)) problems.push(`${label}: the page object does not locate by role, although the suite does`);
  rmSync(root, { recursive: true, force: true });
}

/**
 * A spec gets its page object the way the suite's specs do, and the suite's own fixture file stays as it is.
 * @param {string} label @param {Record<string, string>} files @param {RegExp[]} expected @param {RegExp} unwanted
 */
function followsDelivery(label, files, expected, unwanted) {
  const root = mkdtempSync(join(tmpdir(), "playwright-dialect-fixtures-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  const { stdout } = spawnSync(process.execPath, [join(KIT, "checks", "scaffold.js"), root, "Orders", "--write"], { encoding: "utf8" });
  const read = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : "");
  const output = [stdout, ...walk(root).filter((file) => /orders|base-test/i.test(file)).map((file) => readFileSync(file, "utf8"))].join("\n");
  for (const pattern of expected) if (!pattern.test(output)) problems.push(`${label}: expected ${pattern} in the output`);
  if (unwanted.test(output)) problems.push(`${label}: did not expect ${unwanted} in the output`);
  for (const [path, body] of Object.entries(files)) if (read(path) !== body) problems.push(`${label}: changed ${path}, which the suite already had`);
  rmSync(root, { recursive: true, force: true });
}
const LOGIN_PAGE = `import { expect } from "@playwright/test";\nexport class LoginPage {\n  constructor(page) { this.page = page; }\n  async signIn() { await this.page.locator("#go").click(); }\n}\n`;
followsDelivery("no tests yet", { "package.json": "{}" },
  [/import \{ test \} from "\.\.\/fixtures\/base-test\.js"/, /async \(\{ ordersPage \}\) =>/, /base\.extend\(/], /const orders = new|register/);
followsDelivery("page objects as fixtures", {
  "pages/loginPage.js": LOGIN_PAGE,
  "support/base-test.js": `import { test as base } from "@playwright/test";\nimport { LoginPage } from "../pages/loginPage.js";\nexport const test = base.extend({ loginPage: async ({ page }, use) => { await use(new LoginPage(page)); } });\n`,
  "support/index.js": `export * from "./base-test.js";\n`,
  "tests/shop/login.spec.js": `import { test } from "../../support/index.js";\ntest("signs in", async ({ loginPage }) => { await loginPage.signIn(); });\n`,
  "tests/shop/logout.spec.js": `import { test } from "../../support/index.js";\ntest("signs out", async ({ loginPage }) => { await loginPage.signIn(); });\n`,
}, [/async \(\{ ordersPage \}\) =>/, /from "\.\.\/(?:\.\.\/)?support\/index\.js"/, /^export class OrdersPage/m, /register ordersPage in support\/base-test\.js.*import \{ OrdersPage \}/], /const orders = new|export default/);
followsDelivery("page objects held by one fixture", {
  "pages/loginPage.js": LOGIN_PAGE,
  "support/base-test.js": `import { test as base } from "@playwright/test";\nimport { LoginPage } from "../pages/loginPage.js";\n// Every page object.\nconst screens = {\n  loginPage: LoginPage,\n};\nexport const test = base.extend({ ui: async ({ page }, use) => { await use(build(screens, page)); } });\n`,
  "tests/login.spec.js": `import { test } from "../support/base-test.js";\ntest("signs in", async ({ ui }) => { await ui.loginPage.signIn(); });\n`,
}, [/async \(\{ ui \}\) =>/, /await ui\.ordersPage\.create\("first"\);/, /add `ordersPage: OrdersPage,` to screens/], /const orders = new|\{ ordersPage \}\)/);
followsDelivery("page objects built in the spec", {
  "pages/loginPage.js": LOGIN_PAGE,
  "tests/login.spec.js": `import { test } from "@playwright/test";\nimport { LoginPage } from "../pages/loginPage.js";\ntest("signs in", async ({ page }) => { const login = new LoginPage(page); await login.signIn(); });\n`,
}, [/const orders = new OrdersPage\(page\);/, /import \{ OrdersPage \} from "\.\.\/pages\/ordersPage\.js"/], /\.extend|register/);

scaffoldInto("js");
scaffoldInto("ts");
followsRoles();
scaffoldInto("js", "ts");
scaffoldInto("ts", "js");
pinSurvives("js", "ts");
pinSurvives("ts", "js");

if (problems.length === 0) {
  console.log("check-scaffold: ok (js and ts output pass the invariants, locate and use fixtures as the suite does, and a chosen language survives a re-run)");
  process.exit(0);
}
console.error(`check-scaffold: ${problems.length} problem(s)\n`);
for (const problem of problems) console.error(`  ${problem}`);
process.exit(1);
