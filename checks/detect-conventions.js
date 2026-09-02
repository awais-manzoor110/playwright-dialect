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
// thing it does not re-implement is spec discovery — lib/spec-pattern.js owns that, so the
// detector, the checker and the pre-write hook can never disagree about what a test file is.
// It is a pattern-matcher, not a parser — it reports counts so a reader can judge confidence.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { specMatcher } from "./lib/spec-pattern.js";

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "coverage", ".next", ".nuxt", ".svelte-kit",
  "playwright-report", "test-results", ".turbo", ".cache", "vendor", "__snapshots__",
]);
const TEST_FILE = /\.(spec|test)\.(js|mjs|cjs|jsx|ts|mts|cts|tsx)$/;
const CODE_FILE = /\.(js|mjs|cjs|jsx|ts|mts|cts|tsx)$/;
const TS_EXTENSION = /^\.(ts|tsx|mts|cts)$/;
const PO_PATH = /(^|[\\/])(pages?|page-?objects?|pom|screens?|components?)([\\/]|$)/i;
const PO_CONTENT = /\bclass\s+\w*(Page|Section|Component|Screen)\b|\bextends\s+Base\w*/;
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

/** @param {string} dir @param {string[]} acc */
function walk(dir, acc = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || (entry.name.startsWith(".") && entry.name !== ".claude")) continue;
      walk(full, acc);
    } else if (CODE_FILE.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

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
  const text = readFileSync(found, "utf8");
  const pick = (key) => text.match(new RegExp(`${key}\\s*:\\s*["'\`]([^"'\`]+)`))?.[1];
  return {
    file: relative(root, found) || found,
    source: text,
    testIdAttribute: pick("testIdAttribute"),
    testDir: pick("testDir"),
    testMatch: pick("testMatch"),
    projects: [...text.matchAll(/name\s*:\s*["'`]([^"'`]+)/g)].map((m) => m[1]).slice(0, 8),
    hasBaseURL: /baseURL\s*:/.test(text),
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

function isPageObject(f) {
  if (TEST_FILE.test(f)) return false;
  const rel = relative(root, f);
  if (PO_PATH.test(dirname(rel))) return true;
  try {
    return PO_CONTENT.test(readFileSync(f, "utf8"));
  } catch {
    return false;
  }
}

// A file is a spec if it carries the default `.spec.`/`.test.` infix, or if the project's own
// testMatch claims it — and, for that second case, is not already a page object, so a wide
// pattern such as `**/*.ts` cannot swallow the page objects it also matches.
const pageObjectFiles = files.filter(isPageObject);
const specFiles = files.filter((f) => TEST_FILE.test(f) || (declared.isSpec(relPath(f)) && !isPageObject(f)));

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
  tally(stats.specDirs, dirname(rel).split(sep).slice(0, 3).join("/") || ".");

  for (const [, named, mod] of text.matchAll(/import\s+(?:([^;]*?)\s+from\s+)?["']([^"']+)["']/g)) {
    tally(stats.specImports, mod);
    if (named) {
      const symbols = named.replace(/[{}]/g, " ").split(",").map((sym) => sym.trim().split(/\s+as\s+/)[0].trim());
      // Whichever module exports `test` is the suite's entry point — several other modules are
      // imported far more often, so a raw frequency count picks the wrong one.
      if (symbols.includes("test")) tally(stats.testImportSources, mod);
      for (const clean of symbols) {
        if (clean && clean !== "*" && clean !== "test") tally(stats.specImports, `${mod} → ${clean}`, 0);
      }
    }
  }
  for (const [, params] of text.matchAll(/async\s*\(\s*\{([^}]*)\}/g)) {
    for (const raw of params.split(",")) {
      const fixture = raw.trim().split(/[:=]/)[0].trim();
      if (fixture) tally(stats.fixtures, fixture);
    }
  }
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
  });
}

for (const file of pageObjectFiles) {
  const rel = relative(root, file);
  const text = readFileSync(file, "utf8");
  tally(stats.poDirs, dirname(rel).split(sep).slice(0, 3).join("/") || ".");
  for (const [, cls] of text.matchAll(/\bclass\s+(\w+)/g)) {
    const suffix = cls.match(/(Page|Section|Component|Screen|Panel|Modal|View)$/);
    tally(stats.poClassSuffixes, suffix ? suffix[1] : "<no suffix>");
  }
  for (const [, , mod] of text.matchAll(/import\s+(?:([^;]*?)\s+from\s+)?["']([^"']+)["']/g)) tally(stats.poImports, mod);
  for (const [, named] of text.matchAll(/import\s+\{([^}]*)\}\s+from/g)) {
    for (const sym of named.split(",")) {
      const clean = sym.trim().split(/\s+as\s+/)[0].trim();
      if (/expect|visib|timeout|screenshot|assert|wait|helper/i.test(clean)) tally(stats.poImports, `helper: ${clean}`);
    }
  }
  if (/this\.parent\s*=/.test(text)) tally(stats.composition, "section holds `parent` back-reference");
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
      // (`submitOrderP`). A trailing camelCase *word* is deliberately not a candidate — almost
      // every method name ends in one, so `clickSaveButton` and `clickCancelButton` would
      // report `Button` as a house suffix at 100% confidence.
      const suffix = m[1].match(/[a-z0-9](_[a-z0-9]+)$/i) ?? m[1].match(/[a-z0-9]([A-Z])$/);
      if (suffix) tally(stats.methodSuffixes, suffix[1]);
    }
    if (/getByTestId\s*\(/.test(code)) tally(stats.locatorStyles, "getByTestId()");
    if (/getByRole\s*\(/.test(code)) tally(stats.locatorStyles, "getByRole()");
    if (/getByLabel\s*\(/.test(code)) tally(stats.locatorStyles, "getByLabel()");
    if (/getByPlaceholder\s*\(/.test(code)) tally(stats.locatorStyles, "getByPlaceholder()");
    if (/getByText\s*\(/.test(code)) tally(stats.locatorStyles, "getByText()");
    if (/locator\(\s*[`'"]#/.test(code)) tally(stats.locatorStyles, 'locator("#id")');
    if (/locator\(\s*[`'"]\[[a-z][\w-]*\s*[\^$*|~]?=(?!=)/i.test(code)) tally(stats.locatorStyles, 'locator("[attr=…]")');
    if (/\[[\w-]*\^=/.test(code)) tally(stats.locatorStyles, 'prefix match ("[attr^=…]") — positional-capable');
    if (/\.nth\s*\(/.test(code)) tally(stats.locatorStyles, ".nth() (positional, inside a page object)");
    if (/locator\(\s*[`'"]\s*\/\/|xpath=/.test(code)) tally(stats.locatorStyles, "xpath (!)");
    for (const [, attr] of code.matchAll(/\[([a-z][\w-]*)\s*[\^$*|~]?=(?!=)/gi)) {
      if (!/^(type|href|src|role|class|style|value|name|placeholder|title|alt|for|aria-\w+)$/i.test(attr)) {
        tally(stats.testAttributes, attr);
      }
    }
    if (/getByTestId/.test(code)) tally(stats.testAttributes, `${testIdAttr} (via getByTestId)`);
    if (/locator\(\s*[`'"]#/.test(code)) tally(stats.testAttributes, "id");
    const interp = code.match(/[`'"]#?[\w-]*\$\{\s*([\w.]+)\s*\}/);
    if (interp) tally(stats.keyedIds, /^(index|idx|i)$/.test(interp[1]) ? "positional (index/i/idx) (!)" : "data key");
    if (/waitForTimeout\s*\(/.test(code)) tally(stats.smells, "hard wait in a page object");
    if (/^\s*(?:async\s+)?(?:get|find)[\w$]*\s*\([^)]*\)[^{]*\{\s*$/.test(code)) tally(stats.composition, "get* method (check it returns a value, not a Locator)");
  });
}

const totalMethods = stats.methodNames.length;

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
  return {
    language,
    languageDetected: detectedLanguage,
    languagePinned: pinnedLanguage !== null,
    specExtension: ext,
    specInfix: (pickTop(stats.specInfixes) ?? ".spec.").replace(/^\.|\.$/g, ""),
    specDir: config.testDir?.replace(/^\.\//, "") ?? pickTop(stats.specDirs) ?? "tests",
    pageObjectDir: pickTop(stats.poDirs) ?? "pages",
    pageObjectClassSuffix: (pickTop(stats.poClassSuffixes) ?? "Page").replace("<no suffix>", ""),
    methodSuffix: usesSuffix ? suffixCandidate[0] : "",
    attribute: config.testIdAttribute ?? (attributeRow ? attributeRow.replace(/ \(via.*/, "") : "id"),
    attributeFromConfig: Boolean(config.testIdAttribute),
    importFrom: pickTop(stats.testImportSources) ?? "@playwright/test",
    // A relative import is relative to the spec it was found in, which is not where a new spec
    // will live. Record it as a project-root-relative path so a generator can re-anchor it.
    importFromRoot: (() => {
      const raw = pickTop(stats.testImportSources) ?? "@playwright/test";
      if (!raw.startsWith(".")) return null;
      const seenIn = pickTop(stats.specDirs) ?? ".";
      return join(seenIn, raw).split(sep).join("/");
    })(),
    fixtures: top(stats.fixtures, 4).map(([name]) => name),
    tag: top(stats.tags, 1)[0]?.[0] ?? null,
    tagStyle: pickTop(stats.tagStyle) ?? null,
    testIdPattern: pickTop(stats.testIdSamples) ?? null,
    sectionComposition: [...stats.composition.keys()].some((k) => k.includes("parent")),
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

const hookRows = top(stats.hookCalls, 8).map(([k, v]) => {
  const share = specFiles.length ? Math.round((v / specFiles.length) * 100) : 0;
  const scope = share >= 60 ? "project-wide — include it" : share >= 20 ? "common — check the sibling spec" : "occasional — do NOT add by default";
  return `| \`${k}\` | ${v}/${specFiles.length} specs | ${scope} |`;
});

const report = `# Playwright conventions — detected

<!-- BEGIN GENERATED — regenerate with: node checks/detect-conventions.js
     Everything below "END GENERATED" is hand-written and preserved across regenerations. -->
${pinComment}
Scanned \`${root}\`: **${specFiles.length} spec file(s)**, **${pageObjectFiles.length} page-object file(s)**, ${totalMethods} page-object method(s).
Counts are evidence, not law — where a row says "none found", the skill's generic default applies.

## Decisions for new files

| Question | Answer |
|---|---|
| Language | **${languageLabel(decisions.language)}** (\`${decisions.specExtension}\`)${languageNote} |
| New spec goes in | \`${decisions.specDir}\`, named \`*.${decisions.specInfix}${decisions.specExtension}\` |
| New page object goes in | \`${decisions.pageObjectDir}\`, class named \`<Thing>${decisions.pageObjectClassSuffix}\` |
| Locator attribute | \`${decisions.attribute}\`${decisions.attributeFromConfig ? " (from config)" : ""} |
| Method-name suffix | ${decisions.methodSuffix ? `append \`${decisions.methodSuffix}\`` : "none — do not invent one"} |
| Spec imports \`test\` from | \`${decisions.importFrom}\` |
| Fixtures to destructure | ${decisions.fixtures.length ? decisions.fixtures.map((f) => `\`${f}\``).join(", ") : "_none — construct page objects directly_"} |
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
| Attribute to use for new elements | ${config.testIdAttribute ? `\`${config.testIdAttribute}\` (from config)` : top(stats.testAttributes, 1)[0] ? `\`${top(stats.testAttributes, 1)[0][0].replace(/ \(via.*/, "")}\` (most used)` : "_undecided — see adapters/test-attribute.md_"} |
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
fixed record two tests both mutate is a race. See \`<kit>/skills/playwright-authoring/references/test-data.md\`.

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
  const json = Object.fromEntries(
    Object.entries(stats).map(([k, v]) => [k, v instanceof Map ? Object.fromEntries(top(v, 12)) : v.length]),
  );
  console.log(JSON.stringify({ root, specFiles: specFiles.length, pageObjectFiles: pageObjectFiles.length, config, decisions, ...json }, null, 2));
} else if (flags.has("--print")) {
  console.log(report);
} else {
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
