// The invariant rules, expressed over structure rather than lines.
//
// Every rule reads one of three things the scanner produced: masked `code` (structure, with
// string and comment bodies removed), `literals` (what each string actually contains), or
// `methods` (which method an offset sits in, and whether it is private). Nothing matches raw
// text, so a rule name written in a comment cannot fire, and a selector containing `//` cannot
// hide from the XPath rule.

import { tokenize } from "./tokenize.js";

export const TEST_FILE = /\.(spec|test)\.(js|mjs|cjs|jsx|ts|mts|cts|tsx)$/;
export const CODE_FILE = /\.(js|mjs|cjs|jsx|ts|mts|cts|tsx)$/;
export const PAGE_OBJECT_PATH = /(^|[\\/])(pages?|page-?objects?|pom|screens?|components?)([\\/]|$)/i;
export const PAGE_OBJECT_CONTENT = /\bclass\s+\w*(Page|Section|Component|Screen)\b|\bextends\s+Base\w*/;

const LOCATOR_METHODS =
  "click|dblclick|fill|check|uncheck|selectOption|selectText|hover|tap|press|pressSequentially|type|focus|blur|clear|setInputFiles|dragTo|scrollIntoViewIfNeeded|textContent|innerText|innerHTML|inputValue|getAttribute|isVisible|isHidden|isEnabled|isDisabled|isChecked|isEditable|count|nth|first|last|all|allTextContents|allInnerTexts|waitFor|boundingBox|screenshot";
const PAGE_ACTIONS =
  "locator|click|fill|check|uncheck|selectOption|hover|press|type|goto|waitForSelector|getByRole|getByText|getByTestId|getByLabel|getByPlaceholder|getByTitle|getByAltText";
const CREDENTIAL_KEY = /(password|passwd|pwd|secret|token|apikey|api_key|credential|private_key)\s*[:=]\s*$/i;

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
  if (TEST_FILE.test(normalised)) return "spec";
  if (!CODE_FILE.test(normalised)) return null;
  const directory = normalised.slice(0, normalised.lastIndexOf("/") + 1);
  if (PAGE_OBJECT_PATH.test(directory)) return "page-object";
  if (PAGE_OBJECT_CONTENT.test(source)) return "page-object";
  return isSpecPath?.(normalised) ? "spec" : null;
}

/**
 * @param {{ filePath: string, source: string, kind?: "spec" | "page-object" | null, isSpecPath?: (path: string) => boolean }} input
 * @returns {{ file: string, line: number, rule: string, severity: "error" | "warning", message: string }[]}
 */
export function analyse({ filePath, source, kind, isSpecPath }) {
  const role = kind ?? classify(filePath, source, isSpecPath);
  if (role === null) return [];

  const t = tokenize(source);
  /** @type {{ file: string, line: number, rule: string, severity: "error"|"warning", message: string }[]} */
  const findings = [];
  const seen = new Set();
  const add = (offset, rule, severity, message) => {
    const line = t.lineAt(offset);
    const key = `${line}:${rule}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ file: filePath, line, rule, severity, message });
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

  // ---- rules that apply to both kinds of file -----------------------------

  for (const offset of codeMatches(/\bwaitForTimeout\s*\(|(?<![\w.$])sleep\s*\(/)) {
    add(offset, "no-hard-wait", "error",
      "Hard wait. Assert the signal you are actually waiting for — a web-first assertion, or expect(...).toPass() for a genuine toggle (invariant 5).");
  }
  for (const offset of codeMatches(/\bpage\s*\.\s*pause\s*\(|\$x\s*\(/)) {
    add(offset, "no-page-pause", "error", "page.pause() / $x() left in the file — it hangs or bypasses the run in CI.");
  }
  for (const literal of t.literals) {
    const value = literal.value.trim();
    if (value.startsWith("//") || value.startsWith("(//") || /(^|\s)xpath\s*=/i.test(value)) {
      add(literal.start, "no-xpath", "error", "XPath selector. Use the project's stable test attribute (invariant 1).");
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
    for (const offset of codeMatches(/(?<![\w.$])expect\s*\(/)) {
      add(offset, "no-inline-expect-in-spec", "error",
        "expect(...) called directly in a spec. Wrap it in a page-object assertion method (invariant 3).");
    }
    for (const offset of codeMatches(new RegExp(`\\b[\\w$]+\\s*\\.\\s*[\\w$]+(?:\\([^()]*\\))?\\s*\\.\\s*(?:${LOCATOR_METHODS})\\s*\\(`))) {
      if (directLines.has(t.lineAt(offset))) continue;
      add(offset, "no-locator-leak-in-spec", "error",
        "A Playwright Locator method is being called in the spec, so a locator escaped the page object. Wrap the whole interaction in a page-object method (invariant 3).");
    }
    for (const offset of codeMatches(/\btest\s*(?:\.\s*describe\s*)?\.\s*only\s*\(/)) {
      add(offset, "no-focused-test", "error", "test.only / describe.only left in the file — it silently skips the rest of the suite.");
    }
    for (const offset of codeMatches(/\.\s*[\w$]+\s*\(\s*(?:true|false)\s*[,)]/)) {
      add(offset, "no-boolean-flag-argument", "warning",
        'Boolean literal passed to a page-object method. Prefer a named-state union ("Open" | "Close") so the call site reads without checking the signature (invariant 4).');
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
  }

  // ---- page-object-only ---------------------------------------------------

  if (role === "page-object") {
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
];
