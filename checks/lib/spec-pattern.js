// Resolves which files a project calls tests, so the checker, the hook and the detector all
// agree with `playwright.config`. Without this, spec discovery is hardcoded to the `.spec.` /
// `.test.` infixes: a suite on `testMatch: '**/*.e2e.ts'` reports zero specs, the detector
// infers the wrong language and dialect from nothing, and — worse — the invariants are never
// enforced on those files at all, silently.
//
// Two deliberate choices:
//
//  1. The matcher is a UNION of the project's `testMatch` and the default infixes, never a
//     replacement. Playwright itself replaces the default; we do not, because for linting a
//     false negative (a test file nobody checks) costs more than a false positive, and a union
//     cannot change the verdict on any project that works today.
//
//  2. Setup, teardown and config files are never specs, whatever `testMatch` says. A setup
//     project's pattern is usually declared right next to the real one, and `auth.setup.ts`
//     drives the page directly on purpose — classifying it as a spec would make the pre-write
//     hook block writes to a file that is correct as written.
//
//  3. A pattern that distinguishes tests only by extension — `**/*.ts` — is ignored, because it
//     matches `fixtures.ts` and `playwright.config.ts` as readily as a test, and spec rules
//     applied to a fixture file are false positives. Playwright can afford that pattern; it
//     only ever runs what the file exports. A linter cannot, so it falls back to the default
//     infixes and says so in the report.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { withoutComments } from "./tokenize.js";

/** Playwright's own default, kept as the documented source of the fallback below. */
export const DEFAULT_TEST_MATCH = "**/*.@(spec|test).?(c|m)[jt]s?(x)";

/** Playwright plumbing and type declarations, never specs — see note 2 above. */
export const SETUP_FILE = /\.(setup|teardown)\.[cm]?[jt]sx?$|\.config\.[cm]?[jt]sx?$|\.d\.ts$/;

/**
 * True when a glob narrows tests down by nothing but their extension — see note 3 above. A
 * literal directory segment counts as narrowing (`qa/e2e/*.ts` names a directory of tests);
 * a filename infix counts too (`*.e2e.ts`).
 * @param {string} glob
 */
export function isTooBroad(glob) {
  const trimmed = glob.replace(/^\.?\//, "").replace(/^(\*\*\/)+/, "");
  if (trimmed.includes("/")) return false;
  return /^\*+\.[^.]*$/.test(trimmed) || /^\*+\.[cm]?\[?[jt]/.test(trimmed.replace(/\?\([^)]*\)/g, ""));
}

const REGEX_SPECIAL = /[.+^${}()|[\]\\]/g;
const escapeLiteral = (text) => text.replace(REGEX_SPECIAL, "\\$&");

/** Split on commas or pipes that are not nested inside a group. */
function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(" || char === "[" || char === "{") depth += 1;
    else if (char === ")" || char === "]" || char === "}") depth -= 1;
    if (char === separator && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/** @returns {{ body: string, end: number } | null} the `(...)` starting at `open`, balanced. */
function readGroup(glob, open) {
  let depth = 0;
  for (let i = open; i < glob.length; i += 1) {
    if (glob[i] === "(") depth += 1;
    else if (glob[i] === ")") {
      depth -= 1;
      if (depth === 0) return { body: glob.slice(open + 1, i), end: i };
    }
  }
  return null;
}

/**
 * Translate one glob into an unanchored regex source. Covers the syntax Playwright's own
 * default uses — `**`, `*`, `?`, `@(a|b)`, `?(x)`, `[jt]` — plus `{a,b}`, `+(x)`, `*(x)`.
 * @param {string} glob
 */
function translate(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];

    if (char === "\\") {
      i += 1;
      out += escapeLiteral(glob[i] ?? "");
      continue;
    }

    // Extglob: @(a|b) ?(a) *(a) +(a) !(a)
    if ("@?*+!".includes(char) && glob[i + 1] === "(") {
      const group = readGroup(glob, i + 1);
      if (group) {
        const inner = splitTopLevel(group.body, "|").map(translate).join("|");
        out +=
          char === "?" ? `(?:${inner})?`
          : char === "*" ? `(?:${inner})*`
          : char === "+" ? `(?:${inner})+`
          : char === "!" ? `(?:(?!(?:${inner})$)[^/]*)`
          : `(?:${inner})`;
        i = group.end;
        continue;
      }
    }

    if (char === "*") {
      if (glob[i + 1] === "*") {
        i += 1;
        // `**/` may match zero directories, so the separator is part of the optional group.
        if (glob[i + 1] === "/") {
          i += 1;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
        continue;
      }
      out += "[^/]*";
      continue;
    }

    if (char === "?") {
      out += "[^/]";
      continue;
    }

    if (char === "{") {
      const close = glob.indexOf("}", i);
      if (close !== -1) {
        const inner = splitTopLevel(glob.slice(i + 1, close), ",").map(translate).join("|");
        out += `(?:${inner})`;
        i = close;
        continue;
      }
    }

    if (char === "[") {
      const close = glob.indexOf("]", i + 1);
      if (close !== -1) {
        const body = glob.slice(i + 1, close);
        out += `[${body.startsWith("!") ? `^${body.slice(1)}` : body}]`;
        i = close;
        continue;
      }
    }

    out += escapeLiteral(char);
  }
  return out;
}

/** @param {string} glob @returns {RegExp} anchored, matching a whole forward-slash path. */
export function globToRegExp(glob) {
  const source = translate(glob.replace(/^\.\//, ""));
  // An unrooted pattern is relative to testDir, so let it match at any depth.
  const anchored = glob.startsWith("/") || glob.startsWith("**") ? source : `(?:.*/)?${source}`;
  return new RegExp(`^${anchored}$`);
}

/**
 * Pull every `testMatch` out of a playwright.config source: quoted globs, arrays of them, and
 * regex literals. Patterns naming a setup project are dropped — see note 2 at the top.
 * @param {string} text
 * @returns {{ globs: string[], regexes: RegExp[], ignored: string[] }}
 */
export function parseTestMatch(text) {
  const globs = [];
  const regexes = [];
  const ignored = [];
  for (const [, raw] of text.matchAll(/testMatch\s*:\s*([^,\n}]*(?:\[[^\]]*\])?[^,\n}]*)/g)) {
    const value = raw.trim();
    if (/setup|teardown/i.test(value)) continue;
    const literal = value.match(/^\/((?:[^/\\]|\\.)+)\/([gimsuy]*)/);
    if (literal) {
      try {
        regexes.push(new RegExp(literal[1], literal[2].replace(/[gy]/g, "")));
      } catch {
        // An unparseable regex just means we fall back to the default infixes.
      }
      continue;
    }
    for (const [, glob] of value.matchAll(/["'`]([^"'`]+)["'`]/g)) {
      if (isTooBroad(glob)) ignored.push(glob);
      else globs.push(glob);
    }
  }
  return { globs, regexes, ignored };
}

/**
 * @param {string | null} configText source of playwright.config.*, or null if there is none
 * @returns {{ isSpec: (path: string) => boolean, patterns: string[] }}
 */
export function specMatcher(configText) {
  const { globs, regexes, ignored } = configText
    ? parseTestMatch(withoutComments(configText))
    : { globs: [], regexes: [], ignored: [] };
  const compiled = globs.map(globToRegExp);
  return {
    patterns: [...globs, ...regexes.map(String)],
    ignored,
    isSpec(path) {
      const normalised = path.split("\\").join("/");
      if (SETUP_FILE.test(normalised)) return false;
      return compiled.some((rx) => rx.test(normalised)) || regexes.some((rx) => rx.test(normalised));
    },
  };
}

// ---- locating the config -----------------------------------------------------------------
// The checker gets a root handed to it; the pre-write hook only ever sees one file path, so it
// has to search upward for the project the file belongs to.

const CONFIG_NAMES = ["ts", "mts", "cts", "js", "mjs", "cjs"].map((ext) => `playwright.config.${ext}`);

/** @param {string} dir @returns {string | null} the config source, or null if there is none. */
export function readConfigIn(dir) {
  for (const name of CONFIG_NAMES) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) {
      try {
        return readFileSync(candidate, "utf8");
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Walk up from a file or directory to the nearest playwright.config.
 * @param {string} from @returns {string | null}
 */
export function findConfigFrom(from) {
  let dir = resolve(from);
  for (let hops = 0; hops < 12; hops += 1) {
    const text = readConfigIn(dir);
    if (text !== null) return text;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** @type {Map<string, ReturnType<typeof specMatcher>>} */
const cache = new Map();

/**
 * Matcher for whichever project a path belongs to, memoised per directory — the hook runs on
 * every write, so it must not re-read the config each time.
 * @param {string} from
 */
export function matcherFor(from) {
  const dir = resolve(from);
  let found = cache.get(dir);
  if (!found) {
    found = specMatcher(findConfigFrom(dir));
    cache.set(dir, found);
  }
  return found;
}
