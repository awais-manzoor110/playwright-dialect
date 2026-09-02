#!/usr/bin/env node
// Generates a first spec and page object IN THE PROJECT'S OWN DIALECT — its language, its
// directories, its filename style, its method-name suffix, its locator attribute, its import
// barrel, its tag and test-id conventions, and any hook every one of its specs carries.
//
// This is deliberately not a shipped example file. A static template can only ever be written in
// one project's dialect, which is the problem this kit exists to solve.
//
// Usage:
//   node checks/scaffold.js <project-dir> <FeatureName>            # print to stdout
//   node checks/scaffold.js <project-dir> <FeatureName> --write    # write the files
//
// --language ts|js overrides the language for this run. Without it, the language pinned in the
// project's conventions file wins, and failing that the one its existing specs use.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative as relativePath } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const write = argv.includes("--write");
// Consume a value flag's argument by index so it cannot be mistaken for the root or the feature.
const consumedIndexes = new Set();
/** @param {string} name */
function valueOf(name) {
  const at = argv.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const next = argv[at + 1];
  if (next === undefined || next.startsWith("--")) return undefined;
  consumedIndexes.add(at + 1);
  return next;
}
const languageValue = valueOf("language");
const languageArg = argv.includes("--ts") ? "ts" : argv.includes("--js") ? "js" : languageValue;
const [root = ".", rawFeature = "Example"] = argv.filter((a, i) => !a.startsWith("--") && !consumedIndexes.has(i));

// Passing no --language is not the same as passing the detected one: it lets the pin in the
// project's conventions file decide, which is how a setup-time choice keeps applying.
const detectArgs = [join(KIT, "checks", "detect-conventions.js"), root, "--json"];
if (languageArg) detectArgs.push("--language", languageArg);
const detected = spawnSync(process.execPath, detectArgs, { encoding: "utf8" });
if (detected.status !== 0) {
  console.error(`scaffold: could not read the project — ${detected.stderr.trim()}`);
  process.exit(1);
}
const { decisions: d } = JSON.parse(detected.stdout);

const pascal = rawFeature.replace(/(^|[-_\s])(\w)/g, (_, __, c) => c.toUpperCase()).replace(/[-_\s]/g, "");
const camel = pascal.charAt(0).toLowerCase() + pascal.slice(1);
const kebab = pascal.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
const ts = d.language === "ts";
const suffix = d.methodSuffix ?? "";
const method = (name) => `${name}${suffix}`;
const className = `${pascal}${d.pageObjectClassSuffix || "Page"}`;
const attr = d.attribute;
/** A locator for a keyed element, written in whichever attribute the project uses. */
const keyed = (thing, key) => (attr === "id" ? `\`#${kebab}-${thing}-\${${key}}\`` : `\`[${attr}="${kebab}-${thing}-\${${key}}"]\``);
const plain = (thing) => (attr === "id" ? `"#${kebab}-${thing}"` : `'[${attr}="${kebab}-${thing}"]'`);

const poName = { dotted: `${kebab}.page`, kebab: `${kebab}-page`, camel: `${camel}${d.pageObjectClassSuffix || "Page"}` }[d.pageObjectFileStyle];
const specName = { dotted: `${kebab}`, kebab: `${kebab}`, camel: `${camel}` }[d.specFileStyle];
const poPath = join(d.pageObjectDir, `${poName}${d.specExtension}`);
const specPath = join(d.specDir, `${specName}.${d.specInfix}${d.specExtension}`);

const testId = d.testIdPattern ? `${d.testIdPattern.replace(/#/g, "0")} ` : "";
const titleTag = d.tag && d.tagStyle?.includes("title") ? ` ${d.tag}` : "";
const optionTag = d.tag && !d.tagStyle?.includes("title") ? `, { tag: ["${d.tag}"] }` : "";
const usesFixtures = d.fixtures.length > 0 && d.importFrom !== "@playwright/test";
const fixtureName = usesFixtures ? (d.fixtures.find((f) => f.toLowerCase().includes(camel.toLowerCase())) ?? `${camel}Page`) : "page";
const hooks = (d.projectWideHooks ?? []).map((h) => h.replace(/^beforeEach:\s*/, "").replace(/\s+—.*$/, ""));

/** Re-anchor a project-root-relative module path to the directory the new spec will live in. */
const fromSpec = (targetRootRelative) => {
  const rel = relativePath(dirname(specPath), targetRootRelative).split(/[\\/]/).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
};
const barrel = d.importFromRoot ? fromSpec(d.importFromRoot) : d.importFrom;
const specImport = usesFixtures
  ? `import { test } from "${barrel}";`
  : `import { test } from "@playwright/test";\nimport ${className} from "${fromSpec(join(d.pageObjectDir, poName))}${ts ? "" : d.specExtension}";`;

const hookBlock = hooks.length
  ? `\n  test.beforeEach(async ({ ${[...new Set(hooks.map((h) => h.split(".")[0]))].join(", ")} }) => {\n${hooks.map((h) => `    await ${h};`).join("\n")}\n  });\n`
  : "";

const spec = `${specImport}

test.describe("${pascal}", () => {${hookBlock}
  test("${testId}create and remove a row${titleTag}"${optionTag}, async ({ ${fixtureName} }) => {${
  usesFixtures ? "" : `\n    const ${camel} = new ${className}(page);`
}
    await ${usesFixtures ? fixtureName : camel}.${method("create")}("first");
    await ${usesFixtures ? fixtureName : camel}.${method("expectRowVisibility")}("Visible", "first");

    await ${usesFixtures ? fixtureName : camel}.${method("remove")}("first");
    await ${usesFixtures ? fixtureName : camel}.${method("expectRowVisibility")}("Hidden", "first");
  });
});
`;

const pageObject = ts
  ? `import { expect, type Locator, type Page } from "@playwright/test";

const TIMEOUT_MS = 10_000;

export default class ${className} {
  constructor(private readonly page: Page) {}

  /** Internal: one selector, shared by the methods below. Never exposed to a spec. */
  private row(key: string): Locator {
    return this.page.locator(${keyed("row", "key")});
  }

  async ${method("create")}(name: string): Promise<void> {
    await this.page.locator(${plain("new-input")}).fill(name);
    await this.page.locator(${plain("new-submit-button")}).click();
  }

  async ${method("remove")}(key: string): Promise<void> {
    await this.row(key).locator(${plain("row-remove-button")}).click();
  }

  async ${method("getRowLabel")}(key: string): Promise<string | null> {
    return this.page.locator(${keyed("row-label", "key")}).textContent();
  }

  async ${method("expectRowVisibility")}(state: "Visible" | "Hidden", key: string): Promise<void> {
    const row = this.row(key);
    if (state === "Visible") await expect(row).toBeVisible({ timeout: TIMEOUT_MS });
    else await expect(row).toBeHidden({ timeout: TIMEOUT_MS });
  }
}
`
  : `import { expect } from "@playwright/test";

const TIMEOUT_MS = 10_000;

class ${className} {
  /** @param {import("@playwright/test").Page} page */
  constructor(page) {
    this.page = page;
  }

  // Internal: one selector, shared by the methods below. Never exposed to a spec.
  /** @param {string} key */
  #row(key) {
    return this.page.locator(${keyed("row", "key")});
  }

  /** @param {string} name */
  async ${method("create")}(name) {
    await this.page.locator(${plain("new-input")}).fill(name);
    await this.page.locator(${plain("new-submit-button")}).click();
  }

  /** @param {string} key */
  async ${method("remove")}(key) {
    await this.#row(key).locator(${plain("row-remove-button")}).click();
  }

  /** @param {string} key @returns {Promise<string | null>} */
  async ${method("getRowLabel")}(key) {
    return this.page.locator(${keyed("row-label", "key")}).textContent();
  }

  /** @param {"Visible" | "Hidden"} state @param {string} key */
  async ${method("expectRowVisibility")}(state, key) {
    const row = this.#row(key);
    if (state === "Visible") await expect(row).toBeVisible({ timeout: TIMEOUT_MS });
    else await expect(row).toBeHidden({ timeout: TIMEOUT_MS });
  }
}

export default ${className};
`;

const files = [
  { path: join(root, poPath), body: pageObject },
  { path: join(root, specPath), body: spec },
];

console.log(`scaffold: ${pascal} in this project's dialect — ${d.language.toUpperCase()}, attribute \`${attr}\`${suffix ? `, method suffix \`${suffix}\`` : ", no method suffix"}${hooks.length ? `, ${hooks.length} project-wide hook(s)` : ""}\n`);
for (const file of files) {
  if (!write) {
    console.log(`──── ${file.path} ────`);
    console.log(file.body);
    continue;
  }
  if (existsSync(file.path)) {
    console.log(`  skipped (exists): ${file.path}`);
    continue;
  }
  mkdirSync(dirname(file.path), { recursive: true });
  writeFileSync(file.path, file.body, "utf8");
  console.log(`  wrote: ${file.path}`);
}
if (!write) console.log("Re-run with --write to create these files.");
