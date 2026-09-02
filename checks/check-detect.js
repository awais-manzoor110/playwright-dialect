#!/usr/bin/env node
// Regression fixtures for the detector's dialect reading. Each case builds a throwaway project
// whose conventions are deliberately NOT the kit's defaults, then asserts the detector reports
// them. Without this the detector can quietly go back to assuming `.spec.` and camelCase and
// still print a confident, wrong facts file.
//
// Usage: node checks/check-detect.js
// Exit 0 = every case detected, 1 = a case regressed.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
const problems = [];
const fail = (label, message) => problems.push(`${label}: ${message}`);

/** @param {Record<string, string>} files @returns {string} the project root */
function project(files) {
  const root = mkdtempSync(join(tmpdir(), "playwright-dialect-detect-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return root;
}

/** @param {string} root @returns {{ report: string, json: any } | null} */
function detect(root, label) {
  const run = (args) => spawnSync(process.execPath, [join(KIT, "checks", "detect-conventions.js"), root, ...args], { encoding: "utf8" });
  const printed = run(["--print"]);
  const asJson = run(["--json"]);
  if (printed.status !== 0 || asJson.status !== 0) {
    fail(label, `detect-conventions exited non-zero — ${(printed.stderr || asJson.stderr).trim()}`);
    return null;
  }
  try {
    return { report: printed.stdout, json: JSON.parse(asJson.stdout) };
  } catch (error) {
    fail(label, `--json did not parse: ${error.message}`);
    return null;
  }
}

const CONFIG = (extra) => `import { defineConfig } from "@playwright/test";
export default defineConfig({ testDir: "./qa/e2e", use: { testIdAttribute: "data-qa" }, ${extra} });
`;

const SCREEN = `import { Page, expect } from "@playwright/test";
export default class CheckoutScreen {
  constructor(private readonly page: Page) {}
  async submitOrder_ui(): Promise<void> { await this.page.getByTestId("checkout-submit").click(); }
  async expectTotal_ui(amount: string): Promise<void> { await expect(this.page.getByTestId("checkout-total")).toHaveText(amount); }
}
`;

// A single-line beforeEach: the shape that a line-window scan runs straight past.
const SPEC = `import { test } from "../fixtures";
import CheckoutScreen from "../screens/checkoutScreen";
test.describe("Checkout", () => {
  test.beforeEach(async ({ signedInPage }) => { await signedInPage.goto("/cart"); });
  test("submits an order @smoke", async ({ signedInPage }) => {
    const checkout = new CheckoutScreen(signedInPage);
    await checkout.submitOrder_ui();
    await checkout.expectTotal_ui("$42.00");
  });
});
`;

const SETUP = `import { test as setup } from "@playwright/test";
setup("authenticate", async ({ page }) => {
  await page.goto("/login");
  await page.fill("#user", process.env.USER_NAME ?? "");
});
`;

// ---- 1. a suite whose tests are named by testMatch, not by the default infix -------------
{
  const label = "custom testMatch";
  const root = project({
    "playwright.config.ts": CONFIG(`testMatch: "**/*.e2e.ts", projects: [{ name: "setup", testMatch: /.*\\.setup\\.ts/ }]`),
    "qa/screens/checkoutScreen.ts": SCREEN,
    "qa/e2e/checkout.e2e.ts": SPEC,
    "qa/e2e/auth.setup.ts": SETUP,
  });
  const found = detect(root, label);
  if (found) {
    const { json, report } = found;
    if (json.specFiles !== 1) fail(label, `found ${json.specFiles} spec(s), expected exactly 1 — a testMatch suite must not read as an empty one.`);
    if (json.decisions.language !== "ts") fail(label, `inferred ${json.decisions.language}, expected ts — the language comes from the spec's own extension.`);
    if (json.decisions.specInfix !== "e2e") fail(label, `would name a new spec *.${json.decisions.specInfix}.*, expected *.e2e.* — the project's own infix.`);
    if (!json.decisions.fixtures.includes("signedInPage")) fail(label, `missed the signedInPage fixture (${JSON.stringify(json.decisions.fixtures)}).`);
    if (json.decisions.importFrom !== "../fixtures") fail(label, `imports test from ${json.decisions.importFrom}, expected ../fixtures.`);
    if (json.decisions.tag !== "@smoke") fail(label, `missed the @smoke tag (${json.decisions.tag}).`);
    // The enforcement path matters more than the report: the invariants have to actually run on
    // a testMatch-named spec, and have to stay off a setup file that drives the page on purpose.
    writeFileSync(join(root, "qa/e2e/bad.e2e.ts"), `import { test } from "@playwright/test";
test("bad", async ({ page }) => { await page.waitForTimeout(500); });
`, "utf8");
    const checked = spawnSync(process.execPath, [join(KIT, "checks", "check-specs.js"), root, "--json"], { encoding: "utf8" });
    try {
      const result = JSON.parse(checked.stdout);
      const flagged = new Set(result.findings.map((f) => f.file.split(/[\\/]/).pop()));
      if (!flagged.has("bad.e2e.ts")) fail(label, "check-specs found no violation in a *.e2e.ts spec — the invariants are not being enforced on it at all.");
      if (flagged.has("auth.setup.ts")) fail(label, "check-specs flagged the setup file — the pre-write hook would block writes to a file that is correct as written.");
      if (result.checked.specs !== 2) fail(label, `check-specs counted ${result.checked.specs} spec(s), expected 2 (the e2e spec and the planted one, not the setup file).`);
    } catch (error) {
      fail(label, `check-specs --json did not parse: ${error.message}`);
    }

    // ---- 2. a hook must be bounded by its own parentheses, not by the next `});` line ----
    const hooks = json.decisions.projectWideHooks.join(" ");
    if (!hooks.includes("signedInPage.goto()")) fail(label, `missed the beforeEach body (${JSON.stringify(json.decisions.projectWideHooks)}).`);
    if (/submitOrder_ui|expectTotal_ui/.test(hooks)) fail(label, `attributed a test-body call to beforeEach (${JSON.stringify(json.decisions.projectWideHooks)}) — the single-line hook form bled into the test below.`);

    // ---- 3. an underscore suffix is a suffix ----
    if (json.decisions.methodSuffix !== "_ui") fail(label, `method suffix read as ${JSON.stringify(json.decisions.methodSuffix)}, expected "_ui".`);
  }
  rmSync(root, { recursive: true, force: true });
}

// ---- 4. a trailing capital letter is still a suffix, and a trailing WORD is not ----------
{
  const label = "suffix shapes";
  const root = project({
    "playwright.config.ts": CONFIG("testMatch: \"**/*.spec.ts\""),
    "qa/screens/ordersPage.ts": `export default class OrdersPage {
  async clickSubmitP() {}
  async getTotalP() {}
}
`,
    "qa/e2e/orders.spec.ts": `import { test } from "@playwright/test";\ntest("x", async () => {});\n`,
  });
  const found = detect(root, label);
  if (found && found.json.decisions.methodSuffix !== "P") {
    fail(label, `trailing capital not detected (got ${JSON.stringify(found.json.decisions.methodSuffix)}).`);
  }
  rmSync(root, { recursive: true, force: true });

  const wordRoot = project({
    "playwright.config.ts": CONFIG("testMatch: \"**/*.spec.ts\""),
    "qa/screens/ordersPage.ts": `export default class OrdersPage {
  async clickSaveButton() {}
  async clickCancelButton() {}
}
`,
    "qa/e2e/orders.spec.ts": `import { test } from "@playwright/test";\ntest("x", async () => {});\n`,
  });
  const wordFound = detect(wordRoot, "suffix shapes (word)");
  if (wordFound && wordFound.json.decisions.methodSuffix) {
    fail("suffix shapes (word)", `reported ${JSON.stringify(wordFound.json.decisions.methodSuffix)} as a house suffix — a trailing camelCase word is just a noun, not a convention.`);
  }
  rmSync(wordRoot, { recursive: true, force: true });
}

// ---- 5. a pattern that only names an extension is ignored, and says so ------------------
{
  const label = "over-broad testMatch";
  const root = project({
    "playwright.config.ts": CONFIG("testMatch: \"**/*.ts\""),
    "qa/fixtures.ts": `export const test = null;\n`,
    "qa/e2e/orders.spec.ts": `import { test } from "@playwright/test";\ntest("x", async () => {});\n`,
  });
  const found = detect(root, label);
  if (found) {
    if (found.json.specFiles !== 1) fail(label, `counted ${found.json.specFiles} spec(s), expected 1 — \`**/*.ts\` must not turn fixtures.ts into a spec.`);
    if (!found.report.includes("too broad")) fail(label, "ignored the pattern silently — the report must say why it fell back to the default infixes.");
  }
  rmSync(root, { recursive: true, force: true });
}

if (problems.length === 0) {
  console.log("check-detect: ok (testMatch discovery, hook bounds, and suffix shapes all detected)");
  process.exit(0);
}
console.error(`check-detect: ${problems.length} problem(s)\n`);
for (const problem of problems) console.error(`  ${problem}`);
process.exit(1);
