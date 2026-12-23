#!/usr/bin/env node
// Infers a project's Playwright *dialect* by reading its existing tests, and writes a terse
// facts file the playwright-authoring skill reads instead of assuming house conventions.
//
// Usage:
//   node checks/detect-conventions.js [<root>] [--out <path>] [--language ts|js|auto] [--print] [--json]
//
// Default out: <root>/.claude/playwright-conventions.md
// --language pins the language for NEW files regardless of what the existing specs use, and
// records the pin in the out file so later regenerations keep it. --language auto clears it.
// Anything below the "END GENERATED" marker in an existing out file is preserved verbatim,
// so hand-written facts (run commands, gotchas) survive regeneration.
//
// No npm dependencies on purpose: point it at any project and run it with plain node. The one
// thing it does not re-implement is what counts as a spec or a page object — lib/spec-pattern.js and
// classify() in lib/rules.js own that, so the detector, the checker and the hook can never disagree.
// It is a pattern-matcher, not a parser — it reports counts so a reader can judge confidence.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { classify, PAGE_OBJECT_PATH } from "./lib/rules.js";
import { specMatcher } from "./lib/spec-pattern.js";
import { withoutComments } from "./lib/tokenize.js";
import { leadsOutside, walk } from "./lib/walk.js";

const TS_EXTENSION = /^\.(ts|tsx|mts|cts)$/;
const NOT_A_METHOD = new Set([
  "if", "for", "while", "switch", "catch", "return", "constructor", "function", "typeof",
  "await", "else", "do", "throw", "new", "super", "get", "set", "import", "require",
]);
const KNOWN_PREFIXES = [
  "click", "get", "expect", "assert", "verify", "select", "fill", "type", "set", "open",
  "close", "goto", "navigate", "wait", "is", "has", "should", "check", "extract", "read",
  "toggle", "add", "remove", "create", "delete", "update", "submit", "search", "login",
  "logout", "reset", "ensure", "hover", "drag", "upload", "download", "scroll",
];

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith("--")));
// A value flag consumes its argument BY INDEX, not by string equality: `detect-conventions.js
// ts --language ts` must still read `ts` as the root, and `--language ts` on its own must never
// leave `ts` behind to be mistaken for one.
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
const outArg = valueOf("out");
const languageValue = valueOf("language");
const languageArg = flags.has("--ts") ? "ts" : flags.has("--js") ? "js" : languageValue;
const positional = argv.filter((a, i) => !a.startsWith("--") && !consumedIndexes.has(i));
const root = positional[0] ?? ".";
const outPath = outArg ?? join(root, ".claude", "playwright-conventions.md");

if (languageArg !== undefined && !["ts", "js", "auto"].includes(languageArg)) {
  console.error(`detect-conventions: --language must be ts, js or auto (got "${languageArg}")`);
  process.exit(2);
}

// The generator and the installer read the project through here, so none of the three can answer a
// mistyped path by creating it.
if (!existsSync(root)) {
  console.error(`detect-conventions: no such folder: ${root}`);
  process.exit(2);
}

// Anchored on the marker, not the whole comment: the human-readable half of that line is
// prose and must be free to change without silently dropping the pin.
const LANGUAGE_PIN = /<!--\s*playwright-dialect:language=(ts|js)\b/;

/**
 * A language chosen at setup outlives the evidence. A JS suite migrating to TS has zero .ts
 * specs on day one, so every regeneration would otherwise drag new files back to JS. The flag
 * wins; failing that, a pin left in the out file by an earlier run is honoured; `auto` drops it.
 * @returns {"ts" | "js" | null}
 */
function resolveLanguagePin() {
  if (languageArg === "auto") return null;
  if (languageArg === "ts" || languageArg === "js") return languageArg;
  if (!existsSync(outPath)) return null;
  try {
    return /** @type {"ts" | "js" | null} */ (readFileSync(outPath, "utf8").match(LANGUAGE_PIN)?.[1] ?? null);
  } catch {
    return null;
  }
}
const pinnedLanguage = resolveLanguagePin();

/** What Playwright hands to every test; anything else a test asks for is the project's own fixture. */
const BUILT_IN_FIXTURES = new Set(["page", "context", "browser", "browserName", "request", "playwright", "baseURL", "isMobile"]);

/** @template T @param {Map<T, number>} map @param {T} key @param {number} [n] */
function tally(map, key, n = 1) {
  if (key === undefined || key === null || key === "") return;
  map.set(key, (map.get(key) ?? 0) + n);
}

/** @param {Map<string, number>} map @param {number} [limit] */
function top(map, limit = 6) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
}

/** @param {Map<string, number>} map @param {number} [limit] */
function fmtTop(map, limit = 6) {
  const rows = top(map, limit);
  if (rows.length === 0) return "_none found_";
  return rows.map(([k, v]) => `\`${k}\` (${v})`).join(", ");
}

/**
 * Truncate a line at its first real `//` or `/*` — one that is not inside a string literal.
 * A naive /\/\/.*$/ strip silently eats XPath selectors like locator("//div[...]"), which is
 * exactly what the no-xpath rule needs to see.
 * @param {string} line
 */
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quote) {
      if (char === "\\") i += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "/" && (line[i + 1] === "/" || line[i + 1] === "*")) return line.slice(0, i);
  }
  return line;
}

/**
 * Line on which the call whose `(` sits at `lines[start][open]` closes. Quote- and
 * comment-aware, so a brace inside a string or a `//` note cannot shift the count.
 * @param {string[]} lines @param {number} start @param {number} open
 * @returns {number} the closing line, or `start` if the parentheses never balance.
 */
function callEndLine(lines, start, open) {
  if (open < 0) return start;
  let depth = 0;
  let quote = null;
  let block = false;
  for (let ln = start; ln < lines.length && ln < start + 200; ln += 1) {
    const text = lines[ln];
    for (let i = ln === start ? open : 0; i < text.length; i += 1) {
      const char = text[i];
      if (block) {
        if (char === "*" && text[i + 1] === "/") { block = false; i += 1; }
        continue;
      }
      if (quote) {
        if (char === "\\") i += 1;
        else if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'" || char === "`") { quote = char; continue; }
      if (char === "/" && text[i + 1] === "/") break;
      if (char === "/" && text[i + 1] === "*") { block = true; i += 1; continue; }
      if (char === "(") depth += 1;
      else if (char === ")") {
        depth -= 1;
        if (depth === 0) return ln;
      }
    }
    // A template literal spanning lines keeps `quote` set; that is correct, keep scanning.
  }
  return start;
}

/** Facts the project *declares* in playwright.config.* beat anything inferred from the tests. */
function readPlaywrightConfig() {
  const names = ["ts", "mts", "cts", "js", "mjs", "cjs"].map((ext) => join(root, `playwright.config.${ext}`));
  const found = names.find((candidate) => existsSync(candidate));
  if (!found) return { file: null, source: null };
  // The config that `npm init playwright` writes has half its options commented out.
  const text = withoutComments(readFileSync(found, "utf8"));
  const pick = (key) => text.match(new RegExp(`${key}\\s*:\\s*["'\`]([^"'\`]+)`))?.[1];
  return {
    file: relative(root, found) || found,
    source: text,
    testIdAttribute: pick("testIdAttribute"),
    testDir: pick("testDir"),
    // One for the whole config, or one per project; written from the root, however the config spells it.
    testDirs: [...text.matchAll(/\btestDir\s*:\s*["'`]([^"'`$]+)["'`]/g)].map((m) => relative(root, resolve(root, m[1])).split(sep).join("/") || "."),
    testMatch: pick("testMatch"),
    projects: [...text.matchAll(/name\s*:\s*["'`]([^"'`]+)/g)].map((m) => m[1]).slice(0, 8),
    hasBaseURL: /baseURL\s*:/.test(text),
    hasWebServer: /\bwebServer\s*[:,]/.test(text),
    storageState: pick("storageState"),
    hasSetupProject: /\bdependencies\s*:/.test(text) || /testMatch\s*:\s*[^,]*setup/.test(text),
    fullyParallel: /fullyParallel\s*:\s*true/.test(text) ? "true" : /fullyParallel\s*:\s*false/.test(text) ? "false" : null,
    workers: text.match(/workers\s*:\s*([^,\n}]+)/)?.[1]?.trim() ?? null,
    retries: text.match(/retries\s*:\s*([^,\n}]+)/)?.[1]?.trim() ?? null,
  };
}

const config = readPlaywrightConfig();
const testIdAttr = config.testIdAttribute ?? "data-testid";

const files = walk(root);
const declared = specMatcher(config.source);
const relPath = (f) => relative(root, f).split(sep).join("/");

// The checker's own definition: the default `.spec.`/`.test.` infix or the project's testMatch, minus
// other runners' tests; and page objects, minus the app's own pages and components.
const kinds = new Map(files.map((f) => [f, classify(relPath(f), readFileSync(f, "utf8"), declared.isSpec)]));
const pageObjectFiles = files.filter((f) => kinds.get(f) === "page-object");
const specFiles = files.filter((f) => kinds.get(f) === "spec");
const pageObjectClasses = new Set(pageObjectFiles.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\bclass\s+(\w+)/g)].map((m) => m[1])));

/** Auth, data and isolation live in support files that are neither specs nor page objects. */
function scanSupportFiles(allFiles, stats) {
  for (const file of allFiles) {
    const rel = relative(root, file);
    const name = rel.split(sep).pop() ?? rel;
    let text = "";
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (/\.setup\.[cm]?[jt]sx?$/.test(name)) tally(stats.authSignals, `setup project file: \`${rel}\``);
    if (/storageState/.test(text)) tally(stats.authSignals, "storageState (session reuse)");
    if (/request\.(post|put)\(|apiRequest|request\.newContext/.test(text) && /login|auth|token|session/i.test(text)) {
      tally(stats.authSignals, "API login (faster than driving the form)");
    }
    if (/\bpage\.(fill|getByLabel|locator)\([^)]*(user|email|password)/i.test(text)) tally(stats.authSignals, "UI login through the form");
    if (/process\.env\.[A-Z_]+/.test(text)) tally(stats.authSignals, "credentials from process.env");
    if (/dotenv|loadEnv/.test(text)) tally(stats.authSignals, "dotenv / env files");
    for (const [, role] of text.matchAll(/\b(?:role|userType|persona)\s*[:=]\s*["'`]([\w-]+)/g)) tally(stats.authSignals, `role: ${role}`);

    if (/@faker-js\/faker|\bfaker\./.test(text)) tally(stats.dataSignals, "faker (generated data)");
    if (/\bas const\b/.test(text) && /(test-?data|fixtures?|constants?)/i.test(rel)) tally(stats.dataSignals, "static `as const` data module");
    if (/\.json["'`]\)/.test(text) && /test-?data|fixtures?/i.test(text)) tally(stats.dataSignals, "JSON data file");
    if (/zod|z\.(strictO|o)bject/.test(text)) tally(stats.dataSignals, "zod schema validation");
    if (/(^|[\\/])(test-?data|factories|fixtures?)([\\/]|$)/i.test(dirname(rel))) tally(stats.dataSignals, `data directory: \`${dirname(rel)}\``);
    if (/crypto\.randomUUID|Date\.now\(\)|nanoid/.test(text) && /test-?data|factor|spec|test/i.test(rel)) {
      tally(stats.dataSignals, "per-run unique values (parallel-safe)");
    }

    if (/test\.describe\.serial|describe\.configure\(\s*\{\s*mode:\s*["'`]serial/.test(text)) tally(stats.isolationSignals, "serial describe blocks");
    if (/test\.afterEach|test\.afterAll/.test(text)) tally(stats.isolationSignals, "explicit cleanup hooks");
    if (/workerStorageState|worker\s*:\s*true|\{\s*scope:\s*["'`]worker/.test(text)) tally(stats.isolationSignals, "worker-scoped fixtures");
    if (/\btag\s*:\s*\[/.test(text)) tally(stats.tagStyle, "tag option: `test(name, { tag: [...] })`");
    if (/test\([^)]*@[a-z]/i.test(text)) tally(stats.tagStyle, "tag in the test title");
    if (/describe\([^)]*@[a-z]/i.test(text)) tally(stats.tagStyle, "tag on describe (applies to every test inside)");
  }
}

const stats = {
  specExtensions: new Map(),
  specInfixes: new Map(),
  specDirs: new Map(),
  specImports: new Map(),
  testImportSources: new Map(),
  testEntries: new Map(),
  pageObjectsBy: new Map(),
  poExports: new Map(),
  fixtures: new Map(),
  useKeys: new Map(),
  hooks: new Map(),
  hookCalls: new Map(),
  tags: new Map(),
  testIdSamples: new Map(),
  methodPrefixes: new Map(),
  methodSuffixes: new Map(),
  methodNames: [],
  poImports: new Map(),
  locatorStyles: new Map(),
  testAttributes: new Map(),
  keyedIds: new Map(),
  composition: new Map(),
  smells: new Map(),
  poDirs: new Map(),
  poClassSuffixes: new Map(),
  authSignals: new Map(),
  dataSignals: new Map(),
  isolationSignals: new Map(),
  tagStyle: new Map(),
};

scanSupportFiles(files, stats);

/** How a line finds its elements. Specs count too: a suite without page objects has a style as well. */
function scanLocators(code) {
  for (const how of ["TestId", "Role", "Label", "Placeholder", "Text", "AltText", "Title"]) {
    if (new RegExp(`getBy${how}\\s*\\(`).test(code)) tally(stats.locatorStyles, `getBy${how}()`);
  }
  if (/locator\(\s*[`'"]#/.test(code)) tally(stats.locatorStyles, 'locator("#id")');
  if (/locator\(\s*[`'"]\[[a-z][\w-]*\s*[\^$*|~]?=(?!=)/i.test(code)) tally(stats.locatorStyles, 'locator("[attr=…]")');
  if (/\[[\w-]*\^=/.test(code)) tally(stats.locatorStyles, 'prefix match ("[attr^=…]") — positional-capable');
  if (/\.nth\s*\(/.test(code)) tally(stats.locatorStyles, ".nth() (positional)");
  if (/locator\(\s*[`'"]\s*\/\/|xpath=/.test(code)) tally(stats.locatorStyles, "xpath (!)");
  for (const [, attr] of code.matchAll(/\[([a-z][\w-]*)\s*[\^$*|~]?=(?!=)/gi)) {
    if (!/^(type|href|src|role|class|style|value|name|placeholder|title|alt|for|aria-\w+)$/i.test(attr)) tally(stats.testAttributes, attr);
  }
  if (/getByTestId/.test(code)) tally(stats.testAttributes, `${testIdAttr} (via getByTestId)`);
  if (/locator\(\s*[`'"]#/.test(code)) tally(stats.testAttributes, "id");
}

/** Per spec, every `first.second.method()` in it. @type {[string, string][][]} */
const memberCalls = [];
for (const file of specFiles) {
  const rel = relative(root, file);
  const text = readFileSync(file, "utf8");
  const name = rel.split(sep).pop() ?? rel;
  // Read off the actual filename: `.spec.ts` and `.e2e.ts` are both dialect, and hardcoding the
  // former is what made a testMatch suite report the wrong language and the wrong file name.
  const extension = name.match(/(\.[cm]?[jt]sx?)$/i);
  if (extension) tally(stats.specExtensions, extension[1].toLowerCase());
  const infix = name.match(/\.([a-z0-9]+)\.[cm]?[jt]sx?$/i);
  if (infix) tally(stats.specInfixes, `.${infix[1].toLowerCase()}.`);
  tally(stats.specDirs, dirname(rel).split(sep).join("/"));

  for (const [, named, mod] of text.matchAll(/import\s+(?:([^;]*?)\s+from\s+)?["']([^"']+)["']/g)) {
    tally(stats.specImports, mod);
    if (named) {
      const symbols = named.replace(/[{}]/g, " ").split(",").map((sym) => sym.trim().split(/\s+as\s+/)[0].trim());
      // Whichever module exports `test` is the suite's entry point — several other modules are
      // imported far more often, so a raw frequency count picks the wrong one.
      if (symbols.includes("test")) {
        tally(stats.testImportSources, mod);
        // The same file is `../fixtures` to one spec and `../../fixtures` to another.
        if (mod.startsWith(".")) tally(stats.testEntries, join(dirname(rel), mod).split(sep).join("/"));
      }
      for (const clean of symbols) {
        if (clean && clean !== "*" && clean !== "test") tally(stats.specImports, `${mod} → ${clean}`, 0);
      }
    }
  }
  let injected = false;
  // Hooks take their callback first and tests after a title. Any other function, such as
  // page.evaluate(async ({ rows }) => …) or a helper, destructures an argument of its own.
  for (const [, callee, params] of text.matchAll(/(?:([\w$]+\s*\(|=)\s*)?\basync\s*\(\s*\{([^}]*)\}/g)) {
    if (callee && !/^(?:before|after)(?:Each|All)\b/.test(callee)) continue;
    for (const raw of params.split(",")) {
      const fixture = raw.trim().split(/[:=]/)[0].trim();
      if (!/^[\w$]+$/.test(fixture)) continue;
      tally(stats.fixtures, fixture);
      if (!BUILT_IN_FIXTURES.has(fixture)) injected = true;
    }
  }
  memberCalls.push([...text.matchAll(/(?<![\w.$])([\w$]+)\.([\w$]+)\.[\w$]+\s*\(/g)].map((m) => [m[1], m[2]]));
  // A spec that builds its page objects from a signed-in page fixture still builds them itself.
  const constructs = [...text.matchAll(/\bnew\s+(\w+)\s*\(/g)].some((m) => pageObjectClasses.has(m[1]) || m[1].endsWith("Page"));
  if (constructs) tally(stats.pageObjectsBy, "constructor");
  else if (injected) tally(stats.pageObjectsBy, "fixture");
  for (const [, body] of text.matchAll(/test\.use\(\s*\{([\s\S]*?)\}\s*\)/g)) {
    for (const [, key] of body.matchAll(/(?:^|[\s,{])([A-Za-z_$][\w$]*)\s*:/g)) tally(stats.useKeys, key);
  }
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    const hook = line.match(/test\.(beforeEach|afterEach|beforeAll|afterAll)\(\s*(?:(["'`])([^"'`]*)\2)?/);
    if (hook) {
      tally(stats.hooks, hook[1]);
      // Bound the hook by balancing its own `(`. Looking for a lone `});` line instead misses
      // the single-line form — `test.beforeEach(async ({ page }) => { ... });` closes on the
      // hook's own line — and the scan then ran on into the test below, reporting that test's
      // calls as hooks a new spec must carry.
      const window = lines.slice(i, callEndLine(lines, i, line.indexOf("(", hook.index ?? 0)) + 1).join("\n");
      for (const [, call] of window.matchAll(/await\s+([\w$]+(?:\.[\w$]+)+)\s*\(/g)) {
        tally(stats.hookCalls, `${hook[1]}: ${call}()${hook[3] ? ` — "${hook[3]}"` : ""}`);
      }
    }
    const title = line.match(/\btest(?:\.\w+)*\(\s*(["'`])(.+?)\1/);
    if (title) {
      for (const [tag] of title[2].matchAll(/@[a-z][\w-]*/gi)) tally(stats.tags, tag);
      const id = title[2].match(/^\s*([A-Z]{1,8}[-_ ]?\d{1,6}(?:[-_.]\d{1,3})?)\b/);
      if (id) tally(stats.testIdSamples, id[1].replace(/\d/g, "#"));
    }
    const code = stripComment(line);
    if (/waitForTimeout\s*\(|\bsleep\s*\(/.test(code)) tally(stats.smells, "hard wait (waitForTimeout/sleep)");
    if (/xpath=|locator\(\s*["'`]\s*\/\//.test(code)) tally(stats.smells, "xpath locator");
    if (/\bpage\.(locator|click|fill|goto|getBy\w+)\s*\(/.test(code)) tally(stats.smells, "direct page.* in a spec");
    if (/(?<![\w.])expect\s*\(/.test(code)) tally(stats.smells, "inline expect() in a spec");
    scanLocators(code);
  });
}

for (const file of pageObjectFiles) {
  const rel = relative(root, file);
  const text = readFileSync(file, "utf8");
  tally(stats.poDirs, dirname(rel).split(sep).join("/"));
  for (const [, cls] of text.matchAll(/\bclass\s+(\w+)/g)) {
    const suffix = cls.match(/(Page|Section|Component|Screen|Panel|Modal|View)$/);
    tally(stats.poClassSuffixes, suffix ? suffix[1] : "<no suffix>");
  }
  if (/\bexport\s+default\b/.test(text)) tally(stats.poExports, "default");
  else if (/\bexport\s+(?:abstract\s+)?class\b|\bexport\s*\{/.test(text)) tally(stats.poExports, "named");
  for (const [, , mod] of text.matchAll(/import\s+(?:([^;]*?)\s+from\s+)?["']([^"']+)["']/g)) tally(stats.poImports, mod);
  for (const [, named] of text.matchAll(/import\s+\{([^}]*)\}\s+from/g)) {
    for (const sym of named.split(",")) {
      const clean = sym.trim().split(/\s+as\s+/)[0].trim();
      if (/expect|visib|timeout|screenshot|assert|wait|helper/i.test(clean)) tally(stats.poImports, `helper: ${clean}`);
    }
  }
  // Whatever it is called: a class that takes its page from the object it was given.
  if (/constructor\s*\(\s*(?:\w+\s+)*(\w+)[^)]*\)\s*\{[^}]*this\.page\s*=\s*\1\.page\b/.test(text)) tally(stats.composition, "section holds the screen it belongs to");
  if (/constructor\s*\(\s*(?:(?:public|private|protected|readonly)\s+)*page\b/.test(text)) tally(stats.composition, "constructor(page)");
  if (/\bextends\s+\w+/.test(text)) tally(stats.composition, "extends a base page class");
  if (/\bget\s+[\w$]+\s*\(\s*\)\s*[:{]/.test(text)) tally(stats.composition, "locators exposed as getters");

  const lines = text.split("\n");
  lines.forEach((line) => {
    const code = stripComment(line);
    const m = code.match(/^\s*(?:(?:public|private|protected|static|readonly|override)\s+)*(?:async\s+)?([a-z][\w$]*)\s*\(/);
    if (m && !NOT_A_METHOD.has(m[1])) {
      stats.methodNames.push(m[1]);
      const prefix = KNOWN_PREFIXES.find((p) => m[1].startsWith(p));
      tally(stats.methodPrefixes, prefix ?? `other: ${m[1].match(/^[a-z]+/)?.[0] ?? m[1]}`);
      // Two shapes only: a trailing `_segment` (`submitOrder_ui`) and a lone trailing capital
      // (`submitOrderX`). A trailing camelCase *word* is deliberately not a candidate — almost
      // every method name ends in one, so `clickBasketButton` and `clickVoucherButton` would
      // report `Button` as a house suffix at 100% confidence.
      const suffix = m[1].match(/[a-z0-9](_[a-z0-9]+)$/i) ?? m[1].match(/[a-z0-9]([A-Z])$/);
      if (suffix) tally(stats.methodSuffixes, suffix[1]);
    }
    scanLocators(code);
    const interp = code.match(/[`'"]#?[\w-]*\$\{\s*([\w.]+)\s*\}/);
    if (interp) tally(stats.keyedIds, /^(index|idx|i)$/.test(interp[1]) ? "positional (index/i/idx) (!)" : "data key");
    if (/waitForTimeout\s*\(/.test(code)) tally(stats.smells, "hard wait in a page object");
    if (/^\s*(?:async\s+)?(?:get|find)[\w$]*\s*\([^)]*\)[^{]*\{\s*$/.test(code)) tally(stats.composition, "get* method (check it returns a value, not a Locator)");
  });
}

const totalMethods = stats.methodNames.length;
const ownFixtures = new Map([...stats.fixtures].filter(([name]) => !BUILT_IN_FIXTURES.has(name)));

/** The file that extends `test`: of several, the one that mentions most of the fixtures the specs use. */
function findFixtureFile() {
  const names = [...ownFixtures.keys()];
  const candidates = files.filter((f) => kinds.get(f) === null).flatMap((f) => {
    const text = withoutComments(readFileSync(f, "utf8"));
    if (!/playwright/i.test(text) || !/\bexport\b/.test(text) || !/(?<!expect)\.extend\s*[<(]/i.test(text)) return [];
    return [{ path: relPath(f), score: names.filter((name) => new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b`).test(text)).length }];
  });
  return candidates.sort((a, b) => b.score - a.score || a.path.length - b.path.length)[0]?.path ?? null;
}

/**
 * A fixture that holds the page objects, as in `ui.ordersPage.open()`, when that is how most specs reach
 * them. Its members are registered in the fixture file; the sections of a page object are not.
 * @param {string | null} fixtureFile
 */
function findHolder(fixtureFile) {
  if (!fixtureFile) return null;
  const registered = new Set([...withoutComments(readFileSync(join(root, fixtureFile), "utf8")).matchAll(/([\w$]+)\s*:/g)].map((m) => m[1]));
  const holders = new Map();
  for (const calls of memberCalls) {
    for (const name of new Set(calls.filter(([first, second]) => ownFixtures.has(first) && registered.has(second)).map(([first]) => first))) tally(holders, name);
  }
  const [name, count] = top(holders, 1)[0] ?? [];
  return name && count > (stats.pageObjectsBy.get("fixture") ?? 0) / 2 ? name : null;
}

/** The deepest folder that holds at least four in five of the files, or else the fullest one. @param {Map<string, number>} dirs */
function home(dirs) {
  const total = [...dirs.values()].reduce((sum, n) => sum + n, 0);
  const shares = new Map();
  for (const [dir, n] of dirs) dir.split("/").forEach((_, i, parts) => tally(shares, parts.slice(0, i + 1).join("/"), n));
  const shared = [...shares].filter(([, n]) => n >= total * 0.8).sort((a, b) => b[0].length - a[0].length);
  return shared[0]?.[0] ?? top(dirs, 1)[0]?.[0] ?? null;
}

const isUnder = (dir, folder) => folder === "." || dir === folder || dir.startsWith(`${folder}/`);

/** Of the folders the config names, the one with most of the specs, and of equals the deepest. */
function declaredSpecDir() {
  const specsIn = (folder) => [...stats.specDirs].reduce((sum, [dir, n]) => (isUnder(dir, folder) ? sum + n : sum), 0);
  return (config.testDirs ?? []).map((dir) => ({ dir, specs: specsIn(dir) })).sort((a, b) => b.specs - a.specs || b.dir.length - a.dir.length)[0]?.dir ?? null;
}

/** kebab-case / camelCase / dotted (`app.page.ts`) — copied from whatever the project does. */
function nameStyle(paths) {
  const names = paths.map((f) => (f.split(sep).pop() ?? "").replace(/(?:\.[a-z0-9]+)?\.[cm]?[jt]sx?$/i, ""));
  if (names.some((n) => /\.(page|component|section|screen)$/i.test(n))) return "dotted";
  if (names.some((n) => n.includes("-"))) return "kebab";
  return "camel";
}

/** The one-line answers a writer actually needs, derived from the evidence above. */
function decide() {
  const pickTop = (map) => top(map, 1)[0]?.[0] ?? null;
  const suffixCandidate = top(stats.methodSuffixes, 1)[0];
  const usesSuffix = suffixCandidate && totalMethods > 0 && suffixCandidate[1] / totalMethods >= 0.35;
  const detectedExtension = pickTop(stats.specExtensions) ?? (existsSync(join(root, "tsconfig.json")) ? ".ts" : ".js");
  const detectedLanguage = TS_EXTENSION.test(detectedExtension) ? "ts" : "js";
  const language = pinnedLanguage ?? detectedLanguage;
  // Keep the project's own extension whenever the pin agrees with it, so an .mts suite stays
  // .mts; only a pin that contradicts the suite falls back to the plain extension.
  const ext = language === detectedLanguage ? detectedExtension : language === "ts" ? ".ts" : ".js";
  const attributeRow = pickTop(stats.testAttributes);
  const fixtureFile = findFixtureFile();
  // A folder that is named for page objects outranks a stray class in the app's own source.
  const namedPoDirs = new Map([...stats.poDirs].filter(([dir]) => PAGE_OBJECT_PATH.test(dir) && !/(^|\/)components?(\/|$)/i.test(dir)));
  const pageObjectDir = home(namedPoDirs.size ? namedPoDirs : stats.poDirs) ?? "pages";
  const total = (map, pattern) => [...map].reduce((sum, [key, n]) => (pattern.test(key) ? sum + n : sum), 0);
  return {
    language,
    languageDetected: detectedLanguage,
    languagePinned: pinnedLanguage !== null,
    specExtension: ext,
    specInfix: (pickTop(stats.specInfixes) ?? ".spec.").replace(/^\.|\.$/g, ""),
    specDir: declaredSpecDir() ?? home(stats.specDirs) ?? "tests",
    pageObjectDir,
    // One folder per area, such as `pages/cart`: which one a new page object belongs in is not ours to say.
    pageObjectAreas: [...new Set(top(stats.poDirs, 50).filter(([dir]) => dir !== pageObjectDir && isUnder(dir, pageObjectDir)).map(([dir]) => (pageObjectDir === "." ? dir : dir.slice(pageObjectDir.length + 1)).split("/")[0]))].slice(0, 6),
    pageObjectClassSuffix: (pickTop(stats.poClassSuffixes) ?? "Page").replace("<no suffix>", ""),
    methodSuffix: usesSuffix ? suffixCandidate[0] : "",
    // Role and label, or an attribute: whichever the suite reaches for more often.
    locateBy: total(stats.locatorStyles, /^getBy(?!TestId)/) > total(stats.testAttributes, /./) ? "role" : "attribute",
    attribute: config.testIdAttribute ?? (attributeRow ? attributeRow.replace(/ \(via.*/, "") : "id"),
    attributeFrom: config.testIdAttribute ? "config" : attributeRow ? "suite" : "default",
    importFrom: pickTop(stats.testImportSources) ?? "@playwright/test",
    // A relative import is relative to the spec it was found in, which is not where a new spec
    // will live. Record it as a project-root-relative path so a generator can re-anchor it.
    importFromRoot: pickTop(stats.testImportSources)?.startsWith(".") ? pickTop(stats.testEntries) : null,
    // With nothing to go by, a fixture: a spec then never has to know how a page object is built.
    pageObjectsBy: (stats.pageObjectsBy.get("constructor") ?? 0) > (stats.pageObjectsBy.get("fixture") ?? 0) ? "constructor" : "fixture",
    pageObjectExport: pickTop(stats.poExports) ?? "default",
    fixtureFile,
    pageObjectHolder: findHolder(fixtureFile),
    fixtures: top(ownFixtures, 4).map(([name]) => name),
    tag: top(stats.tags, 1)[0]?.[0] ?? null,
    tagStyle: pickTop(stats.tagStyle) ?? null,
    testIdPattern: pickTop(stats.testIdSamples) ?? null,
    sectionComposition: [...stats.composition.keys()].some((k) => k.startsWith("section holds")),
    pageObjectFileStyle: nameStyle(pageObjectFiles),
    specFileStyle: nameStyle(specFiles),
    projectWideHooks: top(stats.hookCalls, 4)
      .filter(([, count]) => specFiles.length > 0 && count / specFiles.length >= 0.6)
      .map(([call]) => call),
  };
}

const decisions = decide();
const languageLabel = (l) => (l === "ts" ? "TypeScript" : "JavaScript");
const languageNote = !decisions.languagePinned
  ? ""
  : decisions.language === decisions.languageDetected
    ? " — chosen at setup; the existing specs agree"
    : ` — **chosen at setup**, overriding the ${languageLabel(decisions.languageDetected)} the existing specs use`;
// Machine-readable so the choice survives regeneration; see resolveLanguagePin above.
const pinComment = decisions.languagePinned
  ? `<!-- playwright-dialect:language=${decisions.language} — edit this line, or re-run with --language auto to go back to matching the suite -->\n`
  : "";
const suffixTop = top(stats.methodSuffixes, 1)[0];
const suffixRatio = suffixTop && totalMethods ? suffixTop[1] / totalMethods : 0;
const suffixVerdict = suffixTop && suffixRatio >= 0.35
  ? `**yes — trailing \`${suffixTop[0]}\`** on ${suffixTop[1]}/${totalMethods} methods (${Math.round(suffixRatio * 100)}%). Match it on new methods.`
  : totalMethods === 0
    ? "_no page-object methods found — nothing to match._"
    : `**no** — ${suffixTop ? `the most common trailing \`${suffixTop[0]}\` covers only ${Math.round(suffixRatio * 100)}%` : "no repeated suffix"}. Do not invent one.`;

const attributeAnswer = {
  config: `\`${decisions.attribute}\` (from config)`,
  suite: `\`${decisions.attribute}\` (most used)`,
  default: `_nothing to go by, so the kit's default: \`${decisions.attribute}\`. See \`<kit>/adapters/test-attribute.md\`_`,
}[decisions.attributeFrom];
const roleStyles = top(new Map([...stats.locatorStyles].filter(([key]) => /^getBy(?!TestId)/.test(key))), 3);
const locatorAnswer = decisions.locateBy === "attribute"
  ? attributeAnswer
  : `**role and label**, as the suite does: ${roleStyles.map(([how, n]) => `\`${how}\` (${n})`).join(", ")}${decisions.attributeFrom === "default" ? "" : `; ${attributeAnswer} where neither is unique`}`;

const deliveryCounts = `${stats.pageObjectsBy.get("fixture") ?? 0} spec(s) take them as fixtures, ${stats.pageObjectsBy.get("constructor") ?? 0} construct them`;
const deliveryAnswer = decisions.pageObjectsBy === "constructor"
  ? `constructed in the spec, \`new <Thing>${decisions.pageObjectClassSuffix}(page)\` (${deliveryCounts})`
  : stats.pageObjectsBy.size === 0
    ? `**as fixtures**, never \`new\` in a spec (nothing to go by, so the kit's default)${decisions.fixtureFile ? `; register it in \`${decisions.fixtureFile}\`` : ""}`
    : `**as fixtures**, ${decisions.pageObjectHolder ? `held by \`${decisions.pageObjectHolder}\`: \`${decisions.pageObjectHolder}.<thing>${decisions.pageObjectClassSuffix}\`, ` : ""}never \`new\` in a spec (${deliveryCounts}); register a new one ${decisions.fixtureFile ? `in \`${decisions.fixtureFile}\`` : "where the others are"}`;

const hookRows = top(stats.hookCalls, 8).map(([k, v]) => {
  const share = specFiles.length ? Math.round((v / specFiles.length) * 100) : 0;
  const scope = share >= 60 ? "project-wide — include it" : share >= 20 ? "common — check the sibling spec" : "occasional — do NOT add by default";
  return `| \`${k}\` | ${v}/${specFiles.length} specs | ${scope} |`;
});

const report = `# Playwright conventions — detected

<!-- BEGIN GENERATED — regenerate with: node <kit>/checks/detect-conventions.js .
     Everything below "END GENERATED" is hand-written and preserved across regenerations. -->
${pinComment}
Scanned \`${root}\`: **${specFiles.length} spec file(s)**, **${pageObjectFiles.length} page-object file(s)**, ${totalMethods} page-object method(s).
Counts are evidence, not law — where a row says "none found", the skill's generic default applies.

## Decisions for new files

| Question | Answer |
|---|---|
| Language | **${languageLabel(decisions.language)}** (\`${decisions.specExtension}\`)${languageNote} |
| New spec goes in | \`${decisions.specDir}\`, named \`*.${decisions.specInfix}${decisions.specExtension}\` |
| New page object goes in | \`${decisions.pageObjectDir}\`${decisions.pageObjectAreas.length ? ` (by area, such as ${decisions.pageObjectAreas.map((area) => `\`${area}/\``).join(", ")})` : ""}, class named \`<Thing>${decisions.pageObjectClassSuffix}\`, ${decisions.pageObjectExport} export |
| Page objects reach a spec | ${deliveryAnswer} |
| Locate elements by | ${locatorAnswer} |
| Method-name suffix | ${decisions.methodSuffix ? `append \`${decisions.methodSuffix}\`` : "none — do not invent one"} |
| Spec imports \`test\` from | \`${decisions.importFrom}\` |
| The project's own fixtures | ${decisions.fixtures.length ? decisions.fixtures.map((f) => `\`${f}\``).join(", ") : "_none yet_"} |
| Tag a new test | ${decisions.tag ? `\`${decisions.tag}\` style: ${decisions.tagStyle ?? "in the title"}` : "_no tags in this suite_"} |
| Test title id | ${decisions.testIdPattern ? `follows \`${decisions.testIdPattern}\`` : "_no id convention_"} |
| Hooks a new spec must carry | ${decisions.projectWideHooks.length ? decisions.projectWideHooks.map((h) => `\`${h}\``).join("; ") : "**none**"} |

## Declared in playwright.config

${config.file
  ? `| Fact | Value |\n|---|---|\n| Config file | \`${config.file}\` |\n| \`testIdAttribute\` | ${config.testIdAttribute ? `\`${config.testIdAttribute}\` — \`getByTestId()\` resolves this` : "_unset — `getByTestId()` resolves `data-testid`_"} |\n| \`testDir\` | ${config.testDir ? `\`${config.testDir}\`` : "_unset_"} |\n| \`testMatch\` | ${config.testMatch ? `\`${config.testMatch}\`` : "_unset (default `**/*.@(spec|test).?(c|m)[jt]s?(x)`)_"} |\n| Files counted as specs | ${declared.patterns.length ? `\`.spec.\`/\`.test.\` plus ${declared.patterns.map((x) => `\`${x}\``).join(", ")}` : "`.spec.` / `.test.` naming"}${declared.ignored.length ? ` — ${declared.ignored.map((x) => `\`${x}\``).join(", ")} ignored as too broad to tell a test from a fixture file` : ""} |\n| Projects | ${config.projects.length ? config.projects.map((n) => `\`${n}\``).join(", ") : "_none named_"} |\n| \`baseURL\` | ${config.hasBaseURL ? "set — specs may use relative paths" : "_unset — page objects need absolute URLs_"} |`
  : "_no playwright.config.* found at the scanned root._"}

## Files

| Fact | Detected |
|---|---|
| Spec extension | ${fmtTop(stats.specExtensions, 3)} |
| Spec infix | ${fmtTop(stats.specInfixes, 2)} |
| Spec directories | ${fmtTop(stats.specDirs, 4)} |
| Page-object directories | ${fmtTop(stats.poDirs, 4)} |
| Page-object class suffix | ${fmtTop(stats.poClassSuffixes, 4)} |
| Test title id format | ${fmtTop(stats.testIdSamples, 3)} |
| Tags in test titles | ${fmtTop(stats.tags, 6)} |

## Test entry point & fixtures

| Fact | Detected |
|---|---|
| Spec imports \`test\` from | ${fmtTop(stats.testImportSources, 3)} |
| Other spec imports | ${fmtTop(stats.specImports, 5)} |
| Fixtures destructured in tests | ${fmtTop(stats.fixtures, 8)} |
| \`test.use({...})\` keys | ${fmtTop(stats.useKeys, 6)} |
| Hooks used | ${fmtTop(stats.hooks, 4)} |

### Hook bodies — copy only what is project-wide

${hookRows.length ? `| Call | Frequency | Verdict |\n|---|---|---|\n${hookRows.join("\n")}` : "_no hook bodies detected — do not add a hook to a new spec unless asked._"}

## Page-object dialect

| Fact | Detected |
|---|---|
| Method-name suffix | ${suffixVerdict} |
| Method-name prefixes | ${fmtTop(stats.methodPrefixes, 8)} |
| Structure | ${fmtTop(stats.composition, 5)} |
| Shared helpers imported | ${fmtTop(stats.poImports, 8)} |

## Locators

| Fact | Detected |
|---|---|
| Locator styles in use | ${fmtTop(stats.locatorStyles, 6)} |
| Test attribute | ${fmtTop(stats.testAttributes, 4)} |
| Attribute to use where one is needed | ${attributeAnswer} |
| Repeated-element keys | ${fmtTop(stats.keyedIds, 3)} |

## Auth, data, tagging & isolation

| Fact | Detected |
|---|---|
| Auth | ${fmtTop(stats.authSignals, 6)} |
| \`storageState\` in config | ${config.storageState ? `\`${config.storageState}\`` : "_unset_"} |
| Setup project (\`dependencies\`) | ${config.hasSetupProject ? "yes — auth runs once before the suite" : "_none — each test signs in for itself unless a fixture does it_"} |
| Test data | ${fmtTop(stats.dataSignals, 6)} |
| Tag style | ${fmtTop(stats.tagStyle, 3)} |
| Isolation | ${fmtTop(stats.isolationSignals, 4)} |
| \`fullyParallel\` / \`workers\` | ${config.fullyParallel ?? "_unset_"} / ${config.workers ?? "_unset_"} |
| \`retries\` | ${config.retries ?? "_unset_"} |

Parallel execution is what makes data strategy load-bearing: with \`fullyParallel: true\` any
fixed record two tests both mutate is a race. See \`references/test-data.md\` in the skill.

## Existing smells (inherited debt — do not copy these forward)

${top(stats.smells, 8).map(([k, v]) => `- ${k} — ${v} occurrence(s)`).join("\n") || "_none detected._"}

<!-- END GENERATED -->

## Hand-written facts (not detectable)

- Run one test: \`<command>\`
- Run the suite: \`<command>\`
- Required build step before tests: \`<command or none>\`
- Where test accounts / credentials come from: \`<path or secret store>\`
- Project gotchas (timeout floors, forbidden patterns, shared-state reset rules):
  -
`;

if (flags.has("--json")) {
  // Folders in full: the installer has CI check every one of them.
  const json = Object.fromEntries(
    Object.entries(stats).map(([k, v]) => [k, v instanceof Map ? Object.fromEntries(top(v, k.endsWith("Dirs") ? Infinity : 12)) : v.length]),
  );
  console.log(JSON.stringify({ root, specFiles: specFiles.length, pageObjectFiles: pageObjectFiles.length, config, decisions, ...json }, null, 2));
} else if (flags.has("--print")) {
  console.log(report);
} else {
  // A path given with --out is the user's own choice.
  if (outArg === undefined && leadsOutside(root, outPath)) {
    console.error(`detect-conventions: ${outPath} is a link that leads out of this repository, so nothing was written. Remove it if you did not make it.`);
    process.exit(1);
  }
  let finalReport = report;
  if (existsSync(outPath)) {
    const previous = readFileSync(outPath, "utf8");
    const marker = previous.indexOf("<!-- END GENERATED -->");
    if (marker !== -1) {
      const preserved = previous.slice(marker + "<!-- END GENERATED -->".length);
      finalReport = report.slice(0, report.indexOf("<!-- END GENERATED -->") + "<!-- END GENERATED -->".length) + preserved;
    }
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, finalReport, "utf8");
  console.log(`detect-conventions: wrote ${outPath} (${specFiles.length} spec(s), ${pageObjectFiles.length} page object(s), ${totalMethods} method(s))`);
}
