// The invariant rules, expressed over structure rather than lines.
//
// Every rule reads one of three things the scanner produced: masked `code` (structure, with
// string and comment bodies removed), `literals` (what each string actually contains), or
// `methods` (which method an offset sits in, and whether it is private). Nothing matches raw
// text, so a rule name written in a comment cannot fire, and a selector containing `//` cannot
// hide from the XPath rule.

import { closeParen, matchBrace, tokenize } from "./tokenize.js";

export const TEST_FILE = /\.(spec|test)\.(js|mjs|cjs|jsx|ts|mts|cts|tsx)$/;
export const CODE_FILE = /\.(js|mjs|cjs|jsx|ts|mts|cts|tsx)$/;
export const PAGE_OBJECT_PATH = /(^|[\\/])(pages?|page-?objects?|pom|screens?|components?)([\\/]|$)/i;
export const PAGE_OBJECT_CONTENT = /\bclass\s+\w*(Page|Section|Component|Screen)\b|\bextends\s+Base\w*/;

const LOCATOR_METHODS =
  "click|dblclick|fill|check|uncheck|selectOption|selectText|hover|tap|press|pressSequentially|type|focus|blur|clear|setInputFiles|dragTo|scrollIntoViewIfNeeded|textContent|innerText|innerHTML|inputValue|getAttribute|isVisible|isHidden|isEnabled|isDisabled|isChecked|isEditable|count|nth|first|last|all|allTextContents|allInnerTexts|waitFor|boundingBox|screenshot";
const PAGE_ACTIONS =
  "locator|click|fill|check|uncheck|selectOption|hover|press|type|goto|waitForSelector|getByRole|getByText|getByTestId|getByLabel|getByPlaceholder|getByTitle|getByAltText";
const CREDENTIAL_KEY = /(password|passwd|pwd|secret|token|apikey|api_key|credential|private_key)\s*(?::\s*string\s*)?[:=]\s*$/i;

/** Runners whose files are named .test.ts and .spec.ts too. */
const OTHER_RUNNER =
  /(?:\bfrom|\bimport|\brequire\s*\()\s*["'](?:vitest|jest|@jest\/globals|node:test|bun:test|mocha|chai|ava|uvu|cypress|@wdio\/globals|@testing-library\/[^"']+)["']/;
/** What an app imports to render, and a page object never does. */
const APP_SOURCE = /(?:\bfrom|\brequire\s*\()\s*["'](?:react|preact|vue|svelte|solid-js|lit|next|nuxt|@angular|@ionic|@remix-run)\b/;
const TEST_FOLDER = /(^|\/)(?:[\w-]*e2e[\w-]*|tests?|__tests__|specs?|playwright|qa|automation)\//i;

/** Actions Playwright answers with a promise. */
const ACTIONS = new Set(
  "click|dblclick|fill|check|uncheck|setChecked|selectOption|selectText|hover|tap|press|pressSequentially|type|focus|blur|clear|setInputFiles|dragTo|dragAndDrop|scrollIntoViewIfNeeded|dispatchEvent|goto|reload|goBack|goForward|waitFor|waitForURL|waitForLoadState|waitForSelector".split("|"),
);
/** Reads that answer once, without waiting for the page to get there. */
const READS = new Set(
  "isVisible|isHidden|isEnabled|isDisabled|isChecked|isEditable|textContent|innerText|innerHTML|inputValue|getAttribute|count|allTextContents|allInnerTexts".split("|"),
);
/** Assertions that wait for the page, and so mean nothing until they are awaited. */
const WAITING_MATCHER =
  /^(?:toBe(?:Attached|Checked|Disabled|Editable|Empty|Enabled|Focused|Hidden|InViewport|OK|Visible)|toContain(?:Class|Text)|toHave(?:Accessible\w+|Attribute|Class|Count|CSS|Id|JSProperty|Role|Screenshot|Text|Title|URL|Values?)|toMatchAriaSnapshot|toPass)$/;
/** Every way to start an assertion: expect(), expect.soft(), expect.poll() and expect.configure()(). */
const EXPECT_CALL = /(?<![\w.$])expect\s*(?:\.\s*(?:soft|poll|configure)\s*)?\(/g;
/** What an assertion ends in. JavaScript's own toString(), toFixed() and the like are not among them. */
const MATCHER = /^to(?:Be|Contain|Equal|Have|Match|Pass|StrictEqual|Throw)(?![a-z])/;
/** Method names that promise the page was checked. `checkout` and `checkbox` promise nothing. */
const CHECKS = /expect|assert|verif|validat|should|confirm|ensure|wait|check(?!out|box|ed)/i;
const NAMED_AS_ASSERTION = /^[#_]?(?:expect|assert|verify)(?![a-z])/;
/** Every call that can stand in a method without anything being asserted. */
const PLAIN_CALLS = new Set([
  ...ACTIONS, ...READS, ...LOCATOR_METHODS.split("|"), ...PAGE_ACTIONS.split("|"),
  "filter", "and", "or", "frameLocator", "contentFrame", "trim", "toString", "Number", "String", "Boolean", "parseInt", "parseFloat",
]);

/**
 * Jest, Vitest, Mocha and Jasmine use the same file names, and none of these rules is about them.
 * They either get imported by name or hand out `describe`, `it` and `test` as globals; Playwright
 * has no globals, so a file that uses one without ever binding it cannot be Playwright's.
 * @param {string} source
 */
function isAnotherRunner(source) {
  if (OTHER_RUNNER.test(source)) return true;
  const used = source.match(/^[ \t]*(describe|it|test)\s*[.(]/m)?.[1];
  return used !== undefined && !new RegExp(
    `\\bimport\\b[^"';]*\\b${used}\\b[^"';]*\\bfrom\\b|\\b(?:const|let|var)\\s*\\{[^}]*\\b${used}\\b[^}]*\\}\\s*=|\\b(?:const|let|var|function)\\s+${used}\\b`,
  ).test(source);
}

/**
 * `pages/` and `components/` are where an app keeps its own source as well. Inside a test folder
 * the folder name is enough; anywhere else the file has to look as if it drives a browser.
 * @param {string} path @param {string} directory @param {string} source
 */
function isPageObject(path, directory, source) {
  const inFolder = PAGE_OBJECT_PATH.test(directory);
  if (!inFolder && !PAGE_OBJECT_CONTENT.test(source)) return false;
  if (/playwright/i.test(source)) return true;
  if (/\.[jt]sx$/.test(path) || APP_SOURCE.test(source)) return false;
  return !inFolder || TEST_FOLDER.test(directory) || /\bpage\s*[.,)]|locator/i.test(source);
}

/**
 * `isSpecPath` comes from lib/spec-pattern.js and carries the project's own `testMatch`. It is
 * consulted LAST, so a broad pattern like `**\/*.ts` cannot reclassify a page object as a spec,
 * and a project that declares nothing behaves exactly as it did before.
 * @param {string} filePath
 * @param {string} source
 * @param {((path: string) => boolean)} [isSpecPath]
 * @returns {"spec" | "page-object" | null}
 */
export function classify(filePath, source, isSpecPath) {
  const normalised = filePath.split("\\").join("/");
  if (TEST_FILE.test(normalised)) return isAnotherRunner(source) ? null : "spec";
  if (!CODE_FILE.test(normalised)) return null;
  const directory = normalised.slice(0, normalised.lastIndexOf("/") + 1);
  if (isPageObject(normalised, directory, source)) return "page-object";
  return isSpecPath?.(normalised) && !isAnotherRunner(source) ? "spec" : null;
}

/**
 * What a change adds. Counted per rule, so a file that already breaks one stays editable: rewording
 * a line or fixing one of three is fine, a fourth is not.
 * ponytail: swapping one hard wait for another passes; compare lines instead if that gets abused.
 * @template {{ rule: string, text: string }} F
 * @param {F[]} before @param {F[]} after @returns {F[]}
 */
export function newFindings(before, after) {
  const count = (findings, rule) => findings.filter((f) => f.rule === rule).length;
  const known = before.map((f) => `${f.rule}\n${f.text}`);
  return after.filter((f) => {
    const at = known.indexOf(`${f.rule}\n${f.text}`);
    if (at !== -1) known.splice(at, 1);
    return at === -1 && count(after, f.rule) > count(before, f.rule);
  });
}

/**
 * @param {{ filePath: string, source: string, kind?: "spec" | "page-object" | null, isSpecPath?: (path: string) => boolean }} input
 * @returns {{ file: string, line: number, rule: string, severity: "error" | "warning", message: string, text: string }[]}
 */
export function analyse({ filePath, source, kind, isSpecPath }) {
  const role = kind ?? classify(filePath, source, isSpecPath);
  if (role === null) return [];

  const t = tokenize(source);
  /** @type {{ file: string, line: number, rule: string, severity: "error"|"warning", message: string, text: string }[]} */
  const findings = [];
  const seen = new Set();
  const add = (offset, rule, severity, message) => {
    const line = t.lineAt(offset);
    const key = `${line}:${rule}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ file: filePath, line, rule, severity, message, text: t.lineText(line).trim() });
  };

  /** @param {RegExp} pattern @returns {number[]} offsets of each match in masked code */
  const codeMatches = (pattern) => {
    const offsets = [];
    const rx = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    for (let m = rx.exec(t.code); m; m = rx.exec(t.code)) offsets.push(m.index);
    return offsets;
  };

  /** A comment carrying `index ok:` on the finding's line or the line above suppresses it. */
  const suppressedAt = (line) =>
    t.comments.some((c) => /index ok:/i.test(c.value) && [line, line - 1].includes(t.lineAt(c.start)));

  /** What sits inside the first pair of parentheses at or after `offset`. */
  const argumentsAt = (offset) => {
    const open = t.code.indexOf("(", offset);
    return { start: open + 1, end: closeParen(t.code, open) - 1, code: t.code.slice(open + 1, closeParen(t.code, open) - 1) };
  };
  /** The calls along one chain: `this.page.locator("#a").click()` gives locator, then click. */
  const callsAlong = (offset) => {
    const calls = [];
    const link = /\s*[?!]*\.\s*([\w$#]+)\s*(?:<[^<>()]*>\s*)?(\()?/y;
    link.lastIndex = offset + /^[\w$#]*/.exec(t.code.slice(offset, offset + 80))[0].length;
    if (t.code[link.lastIndex] === "(") link.lastIndex = closeParen(t.code, link.lastIndex);
    for (let m = link.exec(t.code); m; m = link.exec(t.code)) {
      if (!m[2]) continue;
      calls.push({ name: m[1], start: m.index, end: closeParen(t.code, link.lastIndex - 1) });
      link.lastIndex = calls[calls.length - 1].end;
      // What a call returns can be called at once: expect.configure({ … })(locator).
      if (t.code[link.lastIndex] === "(") link.lastIndex = closeParen(t.code, link.lastIndex);
    }
    return calls;
  };
  /** What still runs in the block that `offset` sits in, without what its calls are handed. */
  const restOfBlock = (offset) => {
    let [rest, depth] = ["", 0];
    for (let i = offset; i < t.code.length && depth >= 0; i += 1) {
      rest += t.code[i];
      if (t.code[i] === "(") i = closeParen(t.code, i) - 1;
      else if (t.code[i] === "{") depth += 1;
      else if (t.code[i] === "}") depth -= 1;
    }
    return rest;
  };
  /** @param {string} code @returns {string[]} the name of everything called in a stretch of code */
  const calledIn = (code) => [...code.matchAll(/([\w$]+)\s*\(/g)].map((m) => m[1]);
  /** Where an assertion starts, whatever its name: softExpect(row).toBeVisible() is one too, wherever it was set up. */
  const assertions = [...new Set([
    ...codeMatches(EXPECT_CALL),
    ...codeMatches(/(?<![\w.$#])(?!(?:await|return|typeof|void|yield|throw|in|of|case|if|while|for|switch|catch|function)\b)[\w$]+\s*\(/)
      .filter((offset) => callsAlong(offset).some((call) => MATCHER.test(call.name))),
  ])];
  /** True when something from `start` to `end` asserts: an assertion, or a method named like one. */
  const assertsWithin = (start, end) => assertions.some((offset) => offset >= start && offset < end) ||
    calledIn(t.code.slice(start, end)).some((name) => NAMED_AS_ASSERTION.test(name));
  /** True when nothing takes the value of the expression at `offset`: no await, no return, no list. */
  const isDiscarded = (offset) => {
    const before = t.code.slice(Math.max(0, offset - 400), offset);
    const last = before.trimEnd();
    if (last === "" || /[;{})]$/.test(last) || /\b(?:else|do)$/.test(last)) return true;
    // No semicolon, so only a new line ends the statement before this one.
    return /\n/.test(before.slice(last.length)) && /[\w$\]"'`]$/.test(last) &&
      !/\b(?:await|return|void|yield|typeof|new|in|of|case|throw|default|extends)$/.test(last);
  };

  // ---- rules that apply to both kinds of file -----------------------------

  for (const offset of codeMatches(/\bwaitForTimeout\s*\(|(?<![\w.$])sleep\s*\(/)) {
    add(offset, "no-hard-wait", "error",
      "Hard wait. Assert the signal you are actually waiting for — a web-first assertion, or expect(...).toPass() for a genuine toggle (invariant 5).");
  }
  for (const offset of codeMatches(/(?<=(?:\bawait|\breturn|=>)\s*)new\s+Promise\s*(?:<[^>]*>)?\s*\(\s*\(?\s*(\w+)[^()]*\)?\s*=>\s*\{?\s*(?:window\s*\.\s*)?setTimeout\s*\(\s*\1\s*,\s*(?!0\s*\))/)) {
    // Holding back a reply, to see the page while it loads, is a condition and not a wait.
    if (/\.\s*(?:continue|fulfill|abort|fallback|fetch)\s*\(/.test(restOfBlock(offset))) continue;
    add(offset, "no-hard-wait", "error",
      "Hard wait, written as a timer. Assert the signal you are actually waiting for (invariant 5).");
  }
  for (const offset of codeMatches(/\bpage\s*\.\s*pause\s*\(|\$x\s*\(/)) {
    add(offset, "no-page-pause", "error", "page.pause() / $x() left in the file — it hangs or bypasses the run in CI.");
  }
  for (const offset of assertions) {
    const calls = callsAlong(offset);
    const matcher = calls.findIndex((call) => /^to[A-Z]/.test(call.name));
    if (matcher === -1) continue;
    const link = t.code.slice(offset, calls[matcher].start);
    const waits = WAITING_MATCHER.test(calls[matcher].name) || /^expect\s*\.\s*poll\b|\.\s*(?:resolves|rejects)\s*$/.test(link);
    if (waits && isDiscarded(offset)) {
      add(offset, "no-missing-await", "error",
        `${calls[matcher].name}() is not awaited, so the test moves on and passes whatever the page shows. Put \`await\` in front (invariant 7).`);
    }
    const [subject, expected] = [argumentsAt(offset).code.trim(), argumentsAt(calls[matcher].start).code.trim()];
    if (/^(?:true|false|null|undefined|\d+)$/.test(subject) && (subject === expected || /^(?:true toBeTruthy|false toBeFalsy|null toBeNull)$/.test(`${subject} ${calls[matcher].name}`))) {
      add(offset, "no-hollow-assertion", "error",
        "Compares a constant with itself, so it can never fail. Assert something the page shows (invariant 7).");
    }
    const swallow = calls[matcher + 1];
    if (swallow?.name === "catch" && /^(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*\{\s*\}$/.test(argumentsAt(swallow.start).code.trim())) {
      add(swallow.start + 1, "no-swallowed-failure", "error",
        "This throws the failed assertion away, so the test stays green. Let it fail (invariant 7).");
    }
  }
  for (const offset of codeMatches(/\btry\s*\{/)) {
    const open = t.code.indexOf("{", offset);
    const attempt = t.code.slice(open, matchBrace(t.code, open));
    const handler = /^\s*catch\s*(?:\([^)]*\)\s*)?(?=\{)/.exec(t.code.slice(open + attempt.length));
    if (!handler || !assertsWithin(open, open + attempt.length) || /\b(?:return|break|continue)\b/.test(attempt)) continue;
    const at = open + attempt.length + handler[0].length;
    // Logging is not handling. Anything else, a retry or a fallback, is a decision to leave alone.
    const handled = t.code.slice(at + 1, matchBrace(t.code, at) - 1).replace(/\b(?:console|logger|log)\s*\.\s*\w+\s*\([^;\n]*\)?/g, "").replace(/[\s;]/g, "");
    if (handled === "") {
      add(open + attempt.length + handler[0].search(/\S/), "no-swallowed-failure", "error",
        "This catch throws the failed assertion away, so the test stays green. Let it fail, or return a value if this is meant to be a query (invariant 7).");
    }
  }
  for (const offset of codeMatches(new RegExp(`\\.\\s*(?:${[...ACTIONS].join("|")})\\s*\\(`))) {
    if (/\bforce\s*:\s*true\b/.test(argumentsAt(offset).code)) {
      add(offset, "no-forced-action", "warning",
        "`force: true` acts on an element a user could not: one that is covered, disabled or still moving. Wait for the state that makes it usable (invariant 7).");
    }
  }
  for (const offset of codeMatches(/\.\s*(?:evaluate|evaluateAll|\$eval|\$\$eval)\s*\(/)) {
    if (/\.\s*(?:click|submit)\s*\(|\.\s*(?:value|checked)\s*=(?!=)/.test(argumentsAt(offset).code)) {
      add(offset, "no-forced-action", "warning",
        "Clicks or types through JavaScript, which works even when a user could not. Use the locator's own action (invariant 7).");
    }
  }
  for (const offset of codeMatches(/\.\s*(?:fulfill|routeFromHAR)\s*\(/)) {
    add(offset, "no-mocked-response", "warning",
      "The test answers this request itself, so it cannot notice the real one breaking. Keep it for a state you cannot reach otherwise, never for the request the test is about (invariant 7).");
  }
  for (const literal of t.literals) {
    const value = literal.value.trim();
    if (value === "networkidle" && /\b(?:waitUntil\s*:|waitForLoadState\s*\()\s*$/.test(t.code.slice(Math.max(0, literal.start - 40), literal.start))) {
      add(literal.start, "no-hard-wait", "error",
        "Waits for the network to go quiet, which says nothing about the page and never comes with polling or analytics. Assert what the user should see (invariant 5).");
    }
    if (value.startsWith("//") || value.startsWith("(//") || /(^|\s)xpath\s*=/i.test(value)) {
      add(literal.start, "no-xpath", "error", "XPath selector. Use the project's own way of finding elements (invariant 1).");
    }
    const before = t.code.slice(Math.max(0, literal.start - 40), literal.start);
    if (CREDENTIAL_KEY.test(before) && literal.value.length > 3 && !/\$\{|process\.env/.test(literal.value)) {
      add(literal.start, "no-hardcoded-credential", "error",
        "Credential written into the source. Read it from the environment or the project's account helper — never commit a secret, and never put a real account's details in a test file.");
    }
  }

  // ---- spec-only ----------------------------------------------------------

  if (role === "spec") {
    const directLines = new Set();
    for (const offset of codeMatches(new RegExp(`\\bpage\\s*\\.\\s*(?:${PAGE_ACTIONS})\\s*\\(`))) {
      directLines.add(t.lineAt(offset));
      add(offset, "no-direct-locators-in-spec", "error",
        "Direct page.* call in a spec. Move it into a page-object method and call that (invariant 3).");
    }
    for (const offset of codeMatches(/(?<![\w.$])getBy(?:Role|Text|TestId|Label|Placeholder|Title|AltText)\s*\(/)) {
      directLines.add(t.lineAt(offset));
      add(offset, "no-direct-locators-in-spec", "error",
        "Direct getBy* locator in a spec. Move it into a page-object method (invariant 3).");
    }
    for (const offset of assertions) {
      add(offset, "no-inline-expect-in-spec", "error",
        "expect(...) called directly in a spec. Wrap it in a page-object assertion method (invariant 3).");
    }
    for (const offset of codeMatches(new RegExp(`\\b[\\w$]+\\s*\\.\\s*[\\w$]+(?:\\([^()]*\\))?\\s*\\.\\s*(?:${LOCATOR_METHODS})\\s*\\(`))) {
      if (directLines.has(t.lineAt(offset))) continue;
      add(offset, "no-locator-leak-in-spec", "error",
        "A Playwright Locator method is being called in the spec, so a locator escaped the page object. Wrap the whole interaction in a page-object method (invariant 3).");
    }
    for (const offset of codeMatches(/\btest\s*(?:\.\s*\w+\s*)*\.\s*only\s*\(/)) {
      add(offset, "no-focused-test", "error", "test.only / describe.only left in the file — it silently skips the rest of the suite.");
    }
    for (const offset of codeMatches(/\.\s*(?!to[A-Z])[\w$]+\s*\(\s*(?:true|false)\s*[,)]/)) {
      add(offset, "no-boolean-flag-argument", "warning",
        'Boolean literal passed to a page-object method. Prefer a named-state union ("shown" | "hidden") so the call site reads without checking the signature (invariant 4).');
    }
    for (const offset of codeMatches(/\.\s*nth\s*\(/)) {
      add(offset, "no-positional-locator", "error",
        "Positional access in a spec. Position is a page-object concern — expose it as a named method (clickRowByPosition) instead (invariants 1–3).");
    }
    for (const literal of t.literals) {
      if (/:nth-(?:child|of-type)/.test(literal.value)) {
        add(literal.start, "no-positional-locator", "error",
          "Positional CSS selector. Target the item's own stable attribute (invariants 1–2).");
      }
    }
    for (const offset of codeMatches(/(?<![\w.$])test\s*(?:\.\s*(?:only|fail)\s*)*\(/)) {
      const { start, end, code } = argumentsAt(offset);
      if (!/=>|\bfunction\b/.test(code) || assertsWithin(start, end)) continue;
      if (calledIn(code).some((name) => CHECKS.test(name) || /visible|hidden|displayed|equal|contain|match/i.test(name) || /^sees?[A-Z]/.test(name))) continue;
      add(offset, "no-assertionless-test", "warning",
        "Nothing in this test is named like an assertion, so it may pass on a broken app. End on what the user should see (invariant 7).");
    }
    for (const offset of codeMatches(/(?<![\w.$])test\s*(?:\.\s*describe\s*(?:\.\s*\w+\s*)*)?\.\s*(?:skip|fixme)\s*\(\s*(?:["'`)]|true\b)/)) {
      const line = t.lineAt(offset);
      if (t.comments.some((c) => !/^\s*(?:eslint-|@ts-|expect:)/.test(c.value) && Math.abs(t.lineAt(c.end) - line) <= 1)) continue;
      add(offset, "no-skipped-test", "warning",
        "Skipped, and nothing says why. Put the reason and an owner next to it (`// FIXME: …`), or delete the test (invariant 7).");
    }
    // What the test read off the page, so an `if` on it depends on how the page happened to look.
    const reads = [...t.code.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]+)?=\s*await\b/g)].map((m) => m[1]);
    for (const offset of codeMatches(/(?<![\w.$])if\s*\(/)) {
      const condition = argumentsAt(offset);
      const open = condition.end + 1 + /^\s*/.exec(t.code.slice(condition.end + 1))[0].length;
      const end = t.code[open] === "{" ? matchBrace(t.code, open) : t.code.indexOf(";", open);
      if (end === -1 || /^\s*else\b/.test(t.code.slice(end))) continue;
      if (!/\bawait\b/.test(condition.code) && !reads.some((name) => new RegExp(`(?<![\\w.$])${name.replace(/\$/g, "\\$")}\\b`).test(condition.code))) continue;
      if (!assertsWithin(open, end)) continue;
      add(offset, "no-conditional-assertion", "warning",
        "This assertion only runs if the page already looks a certain way; if not, the test passes without checking. Assert that state instead of asking for it (invariant 7).");
    }
    // Page objects, by the two ways a spec gets one: a fixture, or a constructor given the page.
    const pageObjects = new Set([
      ...[...t.code.matchAll(/\(\s*\{([^{}]*)\}\s*(?:,\s*\w+\s*)?(?::[^()]*)?\)\s*=>/g)].flatMap((m) => m[1].split(",").map((name) => name.split(":").pop().trim())),
      ...[...t.code.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]+)?=\s*new\s+[\w$.]+\s*\([^)]*\bpage\b/g)].map((m) => m[1]),
    ].filter((name) => /^[\w$]*(?:page|section|component|screen|panel|modal|dialog|view)$/i.test(name) && name !== "page"));
    for (const name of pageObjects) {
      for (const offset of codeMatches(new RegExp(`(?<![\\w.$])${name.replace(/\$/g, "\\$")}\\s*\\.`))) {
        if (callsAlong(offset).length === 0 || !isDiscarded(offset)) continue;
        add(offset, "no-missing-await", "error",
          "Not awaited, so the test moves on before this has happened, and passes even if it fails. Put `await` in front (invariant 7).");
      }
    }
  }

  // ---- page-object-only ---------------------------------------------------

  if (role === "page-object") {
    const asyncMethods = new Set(t.methods.filter((m) => m.isAsync).map((m) => m.name));
    for (const offset of codeMatches(/(?<![\w.$])this\s*\.(?=\s*[\w$#])/)) {
      const calls = callsAlong(offset);
      const last = calls[calls.length - 1]?.name;
      if (last === undefined || !isDiscarded(offset)) continue;
      if (!ACTIONS.has(last) && !(calls.length === 1 && asyncMethods.has(last))) continue;
      add(offset, "no-missing-await", "error",
        `${last}() is not awaited, so the next line runs before it has happened. Put \`await\` in front (invariant 7).`);
    }
    for (const method of t.methods) {
      if (!NAMED_AS_ASSERTION.test(method.name)) continue;
      const body = t.code.slice(method.body, method.end);
      const calls = calledIn(body);
      // An unknown helper may well assert, so only a body made of plain Playwright calls is certain.
      if (/\bthrow\b/.test(body) || !calls.every((name) => PLAIN_CALLS.has(name) && name !== "waitFor" && name !== "waitForSelector")) continue;
      add(method.body, "no-hollow-assertion", "error",
        `\`${method.name}()\` is named like an assertion but asserts nothing${calls.some((name) => READS.has(name)) ? ", because a read such as isVisible() answers false instead of failing" : ""}. Use expect(locator).toBeVisible() or another web-first assertion (invariant 7).`);
    }
    // Inside toPass() or poll() the whole block runs again, so a single read is retried with it.
    const retried = codeMatches(/(?<![\w.$])expect\s*(?:\.\s*poll\s*)?\(\s*(?:async\b|\(|function\b)/).map(argumentsAt).filter((block) => /=>|\bfunction\b/.test(block.code));
    for (const offset of codeMatches(/(?<![\w.$])expect\s*(?:\.\s*soft\s*)?\(\s*await\b/)) {
      if (retried.some((block) => offset > block.start && offset < block.end)) continue;
      const read = argumentsAt(offset);
      const calls = callsAlong(read.start + /^\s*await\s*/.exec(read.code)[0].length);
      const last = calls[calls.length - 1];
      if (!last || !READS.has(last.name) || !/^\s*(?:,|$)/.test(t.code.slice(last.end, read.end))) continue;
      add(offset, "no-one-shot-assertion", "warning",
        `${last.name}() reads the page once, so this passes or fails on timing. Give expect() the locator and let toBeVisible(), toHaveText() or toHaveCount() wait (invariant 5).`);
    }
    for (const offset of codeMatches(/\b(?:locator|frameLocator|waitForSelector)\s*\(\s*["'`]/)) {
      const literal = t.literals.find((l) => l.start >= offset);
      const selector = (literal?.value ?? "").replace(/\[[^\]]*\]/g, "[]").replace(/\$\{[^}]*\}/g, "x").replace(/(["']).*?\1/g, "");
      if (/^\s*(?:\/\/|\(\/\/|[\w-]+=)|[#[]/.test(selector) || !/(?:^|[\s>+~,(\w*])\.-?[_a-z][\w-]*/i.test(selector)) continue;
      add(offset, "no-brittle-locator", "warning",
        "Located by CSS class alone, which changes with the styling. Use the project's own way of finding elements; where the class belongs to a library, start from an element you do control (invariant 1).");
    }
    for (const offset of codeMatches(/\bgetByText\s*\(/)) {
      if (!callsAlong(offset).some((call) => ACTIONS.has(call.name) && !/^waitFor/.test(call.name))) continue;
      add(offset, "no-brittle-locator", "warning",
        "Acts on whatever carries this text, so it breaks with the copy or the language. Use the project's own way of finding a control (invariant 1).");
    }
    for (const literal of t.literals) {
      if (!/:nth-(?:last-)?(?:child|of-type)\(\s*\d+\s*\)/.test(literal.value) || suppressedAt(t.lineAt(literal.start))) continue;
      add(literal.start, "no-positional-locator", "error",
        "A fixed position in the selector finds whatever happens to sit there. Key it on the item's data, or take the position as a parameter and use .nth() over the static prefix. An \"index ok: <reason>\" comment suppresses this (invariant 2).");
    }
    for (const literal of t.literals) {
      if (!literal.template) continue;
      const positional = literal.value.match(/\$\{\s*(index|idx|i)\s*\}/);
      const looksLikeSelector = literal.value.startsWith("#") || literal.value.includes("[") || literal.value.includes("=");
      if (!positional || !looksLikeSelector) continue;
      const line = t.lineAt(literal.start);
      if (suppressedAt(line)) continue;
      add(literal.start, "no-positional-ids", "error",
        `Selector interpolates '${positional[1]}' (list position) into the attribute value, which makes position part of the app's contract for every test. Key the attribute on the item's data instead; if this method is genuinely ABOUT position, use .nth() over the static prefix. An "index ok: <reason>" comment suppresses this.`);
    }
    for (const offset of codeMatches(/\breturn\b/)) {
      const method = t.methodAt(offset);
      if (method === null || method.isPrivate) continue;
      // Only the LAST call in the returned chain decides: `return x.locator(s)` hands a Locator
      // back, `return x.locator(s).textContent()` hands back a value and is exactly right.
      let cursor = offset + "return".length;
      let depth = 0;
      const limit = Math.min(t.code.length, cursor + 400);
      while (cursor < limit) {
        const char = t.code[cursor];
        if (char === "(" || char === "[") depth += 1;
        else if (char === ")" || char === "]") {
          if (depth === 0) break;
          depth -= 1;
        } else if ((char === ";" || char === "}") && depth === 0) break;
        cursor += 1;
      }
      const chain = [...t.code.slice(offset, cursor).matchAll(/\.\s*([\w$#]+)\s*\(/g)].map((m) => m[1]);
      const tail = chain[chain.length - 1];
      if (tail === undefined || !/^(?:locator|getBy(?:Role|Text|TestId|Label|Placeholder|Title|AltText))$/.test(tail)) continue;
      add(offset, "no-public-locator-return", "warning",
        `${method ? `\`${method.name}()\` is public and returns` : "Public method returns"} a Locator, so a spec can reach it. Sharing one selector between methods is good — mark the helper internal (\`#${method?.name ?? "row"}\`, \`_${method?.name ?? "row"}\`, \`private\`, or a \`@private\` JSDoc). A locator that does reach a spec is reported there as an error.`);
    }
  }

  return findings.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

export const RULE_IDS = [
  "no-hard-wait", "no-page-pause", "no-xpath", "no-hardcoded-credential",
  "no-direct-locators-in-spec", "no-inline-expect-in-spec", "no-locator-leak-in-spec",
  "no-focused-test", "no-boolean-flag-argument", "no-positional-locator",
  "no-positional-ids", "no-public-locator-return",
  "no-assertionless-test", "no-skipped-test", "no-conditional-assertion", "no-missing-await",
  "no-swallowed-failure", "no-hollow-assertion", "no-one-shot-assertion", "no-forced-action",
  "no-mocked-response", "no-brittle-locator",
];
