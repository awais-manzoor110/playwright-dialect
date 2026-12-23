#!/usr/bin/env node
// Generates a first spec and page object IN THE PROJECT'S OWN DIALECT — its language, its
// directories, its filename style, its method-name suffix, its way of locating elements, its fixtures,
// its import barrel, its tag and test-id conventions, and any hook every one of its specs carries.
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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative as relativePath, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { withoutComments } from "./lib/tokenize.js";
import { leadsOutside } from "./lib/walk.js";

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

// It becomes a class name and a file name, so nothing else may be in it.
if (!/^[A-Za-z][\w -]*$/.test(rawFeature)) {
  console.error(`scaffold: "${rawFeature}" cannot be a feature name. Use letters, digits, spaces, - and _, such as Orders.`);
  process.exit(1);
}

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
/** The calls that find each element, by role and label or by attribute, as the suite does. */
const find = d.locateBy === "role"
  ? {
      row: 'getByRole("row", { name: key })',
      rowLabel: 'getByRole("row", { name: key }).getByRole("rowheader")',
      input: 'getByLabel("Name")',
      submit: 'getByRole("button", { name: "Create" })',
      remove: 'getByRole("button", { name: "Remove" })',
    }
  : {
      row: `locator(${keyed("row", "key")})`,
      rowLabel: `locator(${keyed("row-label", "key")})`,
      input: `locator(${plain("new-input")})`,
      submit: `locator(${plain("new-submit-button")})`,
      remove: `locator(${plain("row-remove-button")})`,
    };

const poName = { dotted: `${kebab}.page`, kebab: `${kebab}-page`, camel: `${camel}${d.pageObjectClassSuffix || "Page"}` }[d.pageObjectFileStyle];
const specName = { dotted: `${kebab}`, kebab: `${kebab}`, camel: `${camel}` }[d.specFileStyle];
const poPath = join(d.pageObjectDir, `${poName}${d.specExtension}`);
const specPath = join(d.specDir, `${specName}.${d.specInfix}${d.specExtension}`);

const testId = d.testIdPattern ? `${d.testIdPattern.replace(/#/g, "0")} ` : "";
const titleTag = d.tag && d.tagStyle?.includes("title") ? ` ${d.tag}` : "";
const optionTag = d.tag && !d.tagStyle?.includes("title") ? `, { tag: ["${d.tag}"] }` : "";
const usesFixtures = d.pageObjectsBy === "fixture";
const fixtureName = `${camel}${d.pageObjectClassSuffix || "Page"}`;
const asked = !usesFixtures ? "page" : (d.pageObjectHolder ?? fixtureName);
const subject = !usesFixtures ? camel : d.pageObjectHolder ? `${d.pageObjectHolder}.${fixtureName}` : fixtureName;
const hooks = (d.projectWideHooks ?? []).map((h) => h.replace(/^beforeEach:\s*/, "").replace(/\s+—.*$/, ""));

/** How `from` imports `target`, both relative to the project's root. */
const between = (from, target) => {
  const rel = relativePath(dirname(resolve(root, from)), resolve(root, target)).split(/[\\/]/).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
};
/** TypeScript leaves the extension out, an ES module in JavaScript needs it. */
const modulePath = (path) => (ts ? path.replace(/\.[cm]?[jt]sx?$/, "") : path);
const entryFor = (from) => (d.importFromRoot ? between(from, d.importFromRoot) : d.importFrom);
const importPageObject = (from) =>
  `import ${d.pageObjectExport === "named" ? `{ ${className} }` : className} from "${between(from, modulePath(poPath))}";`;

// The file that hands page objects to the specs. A suite's own is never edited: how it registers them,
// one by one or from a table, is its business, so the line to add is printed instead.
const fixturePath = d.fixtureFile ?? join(dirname(d.pageObjectDir), "fixtures", `base-test${d.specExtension}`);
const fixtureSource = existsSync(join(root, fixturePath)) ? readFileSync(join(root, fixturePath), "utf8") : null;
const register = `${fixtureName}: async ({ page }, use) => {
    await use(new ${className}(page));
  },`;
/** A table of page objects, `const screens = { cartPage: CartPage, … }`, that the fixtures are made from. */
const table = withoutComments(fixtureSource ?? "").match(/\bconst\s+(\w+)[^={]*=\s*\{\s*(?:\w+\s*:\s*[A-Z]\w*\s*,\s*)*\w+\s*:\s*[A-Z]\w*\s*,?\s*\}/)?.[1];
const fixtureType = `{ ${fixtureName}: ${className} }`;
const fixtureFile = `import { test as base } from "${entryFor(fixturePath)}";
${importPageObject(fixturePath)}

${ts ? "" : `/** @type {ReturnType<typeof base.extend<${fixtureType}>>} */\n`}export const test = base.extend${ts ? `<${fixtureType}>` : ""}({
  ${register}
});
`;

// Specs keep the entry point they have. Only a suite on plain Playwright moves to the fixture file.
const specEntry = usesFixtures && (d.importFrom === "@playwright/test" || fixtureSource === null) ? between(specPath, modulePath(fixturePath)) : entryFor(specPath);
const specImport = `import { test } from "${specEntry}";${usesFixtures ? "" : `\n${importPageObject(specPath)}`}`;

const hookBlock = hooks.length
  ? `\n  test.beforeEach(async ({ ${[...new Set(hooks.map((h) => h.split(".")[0]))].join(", ")} }) => {\n${hooks.map((h) => `    await ${h};`).join("\n")}\n  });\n`
  : "";

const spec = `${specImport}

test.describe("${pascal}", () => {${hookBlock}
  test("${testId}create and remove a row${titleTag}"${optionTag}, async ({ ${asked} }) => {${
  usesFixtures ? "" : `\n    const ${camel} = new ${className}(page);`
}
    await ${subject}.${method("create")}("first");
    await ${subject}.${method("expectListed")}("first");

    await ${subject}.${method("remove")}("first");
    await ${subject}.${method("expectGone")}("first");
  });
});
`;

const exported = d.pageObjectExport === "named" ? "export" : "export default";
const pageObject = ts
  ? `import { expect, type Locator, type Page } from "@playwright/test";

${exported} class ${className} {
  constructor(private readonly page: Page) {}

  /** Internal: one selector, shared by the methods below. Never exposed to a spec. */
  private row(key: string): Locator {
    return this.page.${find.row};
  }

  async ${method("create")}(name: string): Promise<void> {
    await this.page.${find.input}.fill(name);
    await this.page.${find.submit}.click();
  }

  async ${method("remove")}(key: string): Promise<void> {
    await this.row(key).${find.remove}.click();
  }

  async ${method("getRowLabel")}(key: string): Promise<string | null> {
    return this.page.${find.rowLabel}.textContent();
  }

  async ${method("expectListed")}(key: string): Promise<void> {
    await expect(this.row(key)).toBeVisible();
  }

  async ${method("expectGone")}(key: string): Promise<void> {
    await expect(this.row(key)).toBeHidden();
  }
}
`
  : `import { expect } from "@playwright/test";

${exported} class ${className} {
  /** @param {import("@playwright/test").Page} page */
  constructor(page) {
    this.page = page;
  }

  /**
   * Internal: one selector, shared by the methods below. Never exposed to a spec.
   * @param {string} key
   */
  #row(key) {
    return this.page.${find.row};
  }

  /** @param {string} name */
  async ${method("create")}(name) {
    await this.page.${find.input}.fill(name);
    await this.page.${find.submit}.click();
  }

  /** @param {string} key */
  async ${method("remove")}(key) {
    await this.#row(key).${find.remove}.click();
  }

  /** @param {string} key @returns {Promise<string | null>} */
  async ${method("getRowLabel")}(key) {
    return this.page.${find.rowLabel}.textContent();
  }

  /** @param {string} key */
  async ${method("expectListed")}(key) {
    await expect(this.#row(key)).toBeVisible();
  }

  /** @param {string} key */
  async ${method("expectGone")}(key) {
    await expect(this.#row(key)).toBeHidden();
  }
}
`;

const files = [
  { path: join(root, poPath), body: pageObject },
  ...(usesFixtures && fixtureSource === null ? [{ path: join(root, fixturePath), body: fixtureFile }] : []),
  { path: join(root, specPath), body: spec },
];

console.log(`scaffold: ${pascal} in this project's dialect — ${d.language.toUpperCase()}, ${d.locateBy === "role" ? "role and label locators" : `attribute \`${attr}\``}${suffix ? `, method suffix \`${suffix}\`` : ", no method suffix"}${hooks.length ? `, ${hooks.length} project-wide hook(s)` : ""}\n`);
const outside = write && files.find((file) => leadsOutside(root, file.path));
if (outside) {
  console.error(`scaffold: ${outside.path} is outside this repository, so nothing was written.`);
  process.exit(1);
}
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
if (usesFixtures && fixtureSource !== null && !new RegExp(`\\b${fixtureName}\\b`).test(fixtureSource)) {
  const entry = table ? `add \`${fixtureName}: ${className},\` to ${table}` : `add \`${register.replace(/\s+/g, " ")}\`, or however the others are registered`;
  console.log(`  register ${fixtureName} in ${fixturePath}, or the new spec cannot run: ${entry}, and import it with \`${importPageObject(fixturePath)}\``);
}
if (!write) console.log("Re-run with --write to create these files.");
