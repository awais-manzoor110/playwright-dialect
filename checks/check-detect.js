#!/usr/bin/env node
// Regression fixtures for the detector's dialect reading. Each case builds a throwaway project
// whose conventions are deliberately NOT the kit's defaults, then asserts the detector reports
// them. Without this the detector can quietly go back to assuming `.spec.` and camelCase and
// still print a confident, wrong facts file.
//
// Usage: node checks/check-detect.js
// Exit 0 = every case detected, 1 = a case regressed.

import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
    if (json.decisions.pageObjectsBy !== "constructor") fail(label, "read a page object built from the signedInPage fixture as if it were a fixture itself.");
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
  async clickSubmitX() {}
  async getTotalX() {}
}
`,
    "qa/e2e/orders.spec.ts": `import { test } from "@playwright/test";\ntest("x", async () => {});\n`,
  });
  const found = detect(root, label);
  if (found && found.json.decisions.methodSuffix !== "X") {
    fail(label, `trailing capital not detected (got ${JSON.stringify(found.json.decisions.methodSuffix)}).`);
  }
  rmSync(root, { recursive: true, force: true });

  const wordRoot = project({
    "playwright.config.ts": CONFIG("testMatch: \"**/*.spec.ts\""),
    "qa/screens/ordersPage.ts": `export default class OrdersPage {
  async clickBasketButton() {}
  async clickVoucherButton() {}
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

// ---- 4b. page objects as fixtures: from which file, and which names are no fixtures --------
{
  const label = "page objects as fixtures";
  const spec = (title, extra = "") => `import { test } from "../../support/index";\ntest("${title}", async ({ ordersPage, page }) => { await ordersPage.open(); ${extra} });\n`;
  const root = project({
    "playwright.config.ts": `import { defineConfig } from "@playwright/test";
export default defineConfig({ projects: [{ name: "smoke", testDir: "./smoke" }, { name: "e2e", testDir: "./qa/e2e" }] });
`,
    "qa/screens/ordersPage.ts": `import type { Page } from "@playwright/test";\nexport class OrdersPage {\n  constructor(private readonly page: Page) {}\n  async open() { await this.page.goto("/"); }\n}\n`,
    "qa/support/base-test.ts": `import { test as base } from "@playwright/test";\nimport { OrdersPage } from "../screens/ordersPage";\nexport const test = base.extend<{ ordersPage: OrdersPage }>({ ordersPage: async ({ page }, use) => { await use(new OrdersPage(page)); } });\n`,
    "qa/support/expect.ts": `import { expect as base } from "@playwright/test";\nexport const expect = base.extend({});\n`,
    "qa/support/index.ts": `export * from "./base-test";\n`,
    "qa/e2e/orders/keep.spec.ts": spec("keeps", "await page.evaluate(async ({ rows }) => rows, { rows: 1 });"),
    "qa/e2e/orders/list.spec.ts": spec("lists") + `const grid = async ({ cols }: { cols: number }) => cols;\n`,
  });
  const found = detect(root, label);
  if (found) {
    const { decisions } = found.json;
    const expected = { pageObjectsBy: "fixture", pageObjectExport: "named", fixtureFile: "qa/support/base-test.ts", importFromRoot: "qa/support/index", specDir: "qa/e2e", fixtures: ["ordersPage"] };
    for (const [key, value] of Object.entries(expected)) {
      if (JSON.stringify(decisions[key]) !== JSON.stringify(value)) fail(label, `${key} read as ${JSON.stringify(decisions[key])}, expected ${JSON.stringify(value)}.`);
    }
    if (!/reach a spec \| \*\*as fixtures\*\*.*qa\/support\/base-test\.ts/.test(found.report)) fail(label, "the report does not say that page objects are fixtures, and where to register one.");
  }
  rmSync(root, { recursive: true, force: true });
}

// ---- 4c. deep folders, one per area, and a fixture that holds every page object -----------
{
  const label = "page objects held by one fixture";
  const deep = "apps/web/tests/e2e/support/pageObjects";
  const areas = ["orders", "cart", "catalogue", "returns", "vouchers", "reviews", "wishlist", "stock", "parcels", "gifts", "offers", "stores", "extra"];
  const pageObject = (area) => `import type { Page } from "@playwright/test";\nexport class ${area}Page {\n  constructor(private readonly page: Page) {}\n  async open() { await this.page.goto("/"); }\n}\n`;
  const root = project({
    "playwright.config.ts": `import { defineConfig } from "@playwright/test";\nexport default defineConfig({ testDir: "../${"$"}{name}" });\n`,
    ...Object.fromEntries(areas.map((area) => [`${deep}/${area}/${area}Page.ts`, pageObject(area)])),
    // The app's own class, in a folder that is not one for page objects.
    "src/ui/viewPage.ts": `export class ViewPage { constructor(public page: number) {} }\n`,
    "apps/web/tests/e2e/support/base-test.ts": `import { test as base } from "@playwright/test";
const screens = { ${areas.map((area) => `${area}Page: ${area}Page`).join(", ")} };
export const test = base.extend<{ ui: any, guest: any }>({ ui: async ({ page }, use) => { await use(build(page)); }, guest: async ({ page }, use) => { await use(build(page)); } });
`,
    ...Object.fromEntries(["a", "b", "c"].map((name) => [`apps/web/tests/e2e/specs/${name}/${name}.spec.ts`, `import { test } from "../../support/base-test";\ntest("${name}", async ({ ui${name === "a" ? ", guest" : ""} }) => { await ui.ordersPage.open(); ${name === "a" ? "await guest.ordersPage.open();" : ""} });\n`])),
  });
  const found = detect(root, label);
  if (found) {
    const { decisions, poDirs } = found.json;
    const expected = { pageObjectDir: deep, specDir: "apps/web/tests/e2e/specs", pageObjectHolder: "ui", pageObjectsBy: "fixture" };
    for (const [key, value] of Object.entries(expected)) if (decisions[key] !== value) fail(label, `${key} read as ${JSON.stringify(decisions[key])}, expected ${JSON.stringify(value)}.`);
    if (!decisions.pageObjectAreas.includes("cart")) fail(label, "did not see that page objects are kept in one folder per area.");
    if (areas.some((area) => !poDirs[`${deep}/${area}`])) fail(label, "--json leaves folders out, so CI would never check them.");
    if (!found.report.includes("`ui.<thing>Page`")) fail(label, "the report does not say that page objects are reached through ui.");
  }
  rmSync(root, { recursive: true, force: true });

  // The sections of a page object look the same in a spec, and are no reason to call it a holder.
  const sections = project({
    "pages/ordersPage.js": `import { expect } from "@playwright/test";\nexport class OrdersPage {\n  constructor(page) { this.page = page; this.toolbar = new Toolbar(this); }\n}\n`,
    "fixtures.js": `import { test as base } from "@playwright/test";\nexport const test = base.extend({ ordersPage: async ({ page }, use) => { await use(new OrdersPage(page)); } });\n`,
    "tests/orders.spec.js": `import { test } from "../fixtures.js";\ntest("x", async ({ ordersPage }) => { await ordersPage.toolbar.save(); });\n`,
  });
  const flat = detect(sections, label);
  if (flat && flat.json.decisions.pageObjectHolder !== null) fail(label, `took ${flat.json.decisions.pageObjectHolder} and its sections for a fixture that holds page objects.`);
  rmSync(sections, { recursive: true, force: true });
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

// ---- 6. an app next to its tests: its source and unit tests are not the suite -----------
{
  const label = "app beside a role-based suite";
  const root = project({
    // Commented out, so none of these is a decision anyone made.
    "playwright.config.ts": `import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  // webServer: { command: "npm start" },
  // testMatch: "**/*.check.ts",
  use: { /* testIdAttribute: "data-old" */ },
});
`,
    "src/components/LoginForm.tsx": `import { useState } from "react";
export function LoginForm() { const [error] = useState({ password: "Password is required" }); return <p id="error">{error.password}</p>; }
`,
    "src/components/LoginForm.test.tsx": `import { expect, it } from "vitest";\nit("renders", () => { expect(true).toBe(true); });\n`,
    "e2e/pages/loginPage.ts": `import { Page, expect } from "@playwright/test";
export class LoginPage {
  constructor(private readonly page: Page) {}
  async signIn(name: string) { await this.page.getByLabel("Name").fill(name); await this.page.getByRole("button", { name: "Sign in" }).click(); }
  async expectGreeting() { await expect(this.page.getByRole("heading", { name: "Orders" })).toBeVisible(); }
}
`,
    "e2e/amount.check.ts": `export const amount = (text: string) => Number(text);\n`,
    // Role locators in the spec too: a suite that has not moved them into page objects yet.
    "e2e/login.spec.ts": `import { expect, test } from "@playwright/test";
test("signs in", async ({ page }) => { await page.getByRole("button", { name: "Sign in" }).click(); await expect(page.getByRole("alert")).toBeHidden(); });
`,
  });
  try {
    symlinkSync(join(root, "nowhere.ts"), join(root, "e2e", "gone.ts"));
  } catch {
    // Windows may refuse to create one, and then there is nothing to trip over.
  }
  const found = detect(root, label);
  if (found) {
    const { json, report } = found;
    if (json.specFiles !== 1) fail(label, `counted ${json.specFiles} spec(s), expected 1 — a Vitest file is not a Playwright spec.`);
    const { stdout } = spawnSync(process.execPath, [join(KIT, "checks", "check-specs.js"), root, "--json"], { encoding: "utf8" });
    if (JSON.parse(stdout || "{}").checked?.specs !== json.specFiles) fail(label, "check-specs and the detector disagree about which files are tests.");
    if (json.pageObjectFiles !== 1) fail(label, `counted ${json.pageObjectFiles} page object(s), expected 1 — a React component is not one.`);
    if (json.decisions.pageObjectDir !== "e2e/pages") fail(label, `would put a page object in ${json.decisions.pageObjectDir}, expected e2e/pages.`);
    if (json.decisions.locateBy !== "role") fail(label, `would locate by ${json.decisions.locateBy}, expected role — the suite uses nothing else.`);
    if (!/Locate elements by \| \*\*role and label\*\*/.test(report)) fail(label, "the report does not tell the agent to locate by role and label.");
    if (json.config.hasWebServer || json.decisions.attribute === "data-old") fail(label, "read a setting that is commented out of the config.");
  }
  const checked = spawnSync(process.execPath, [join(KIT, "checks", "check-specs.js"), join(root, "src"), "--json"], { encoding: "utf8" });
  if (checked.status !== 2) fail(label, "check-specs found something to check in the app's own source — the hook would block writes to it.");
  rmSync(root, { recursive: true, force: true });
}

if (problems.length === 0) {
  console.log("check-detect: ok (testMatch discovery, hook bounds, suffix shapes, page objects as fixtures, and an app beside its suite all detected)");
  process.exit(0);
}
console.error(`check-detect: ${problems.length} problem(s)\n`);
for (const problem of problems) console.error(`  ${problem}`);
process.exit(1);
