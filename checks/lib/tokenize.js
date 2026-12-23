// A structural scanner for JS/TS source: it separates code from strings and comments before
// any rule looks at the file, and resolves class/method boundaries.
//
// This is what stops a rule from firing on its own name inside a comment, or from missing a
// selector because the selector contained `//`. Line-by-line regex cannot do either: it has no
// way to know whether the text it matched was code, a string, or a comment.
//
// Not a full parser — it does not build an expression tree. It resolves exactly the three
// things the rules need: where code is, what every literal contains, and which method a given
// offset sits inside.

/** Characters after which a `/` starts a regex literal rather than a division. */
const REGEX_PRECEDERS = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^", "\n"]);

/**
 * @typedef {{ start: number, end: number, value: string, template: boolean }} Literal
 * @typedef {{ start: number, end: number, value: string }} Comment
 * @typedef {{ name: string, isPrivate: boolean, isAsync: boolean, start: number, body: number, end: number, className: string | null }} MethodScope
 * @typedef {{ source: string, code: string, literals: Literal[], comments: Comment[], methods: MethodScope[], lineAt: (offset: number) => number, lineText: (line: number) => string }}
 */

/**
 * @param {string} source
 * @returns {{ code: string, literals: Literal[], comments: Comment[] }}
 */
function scan(source) {
  // `code` keeps the exact length of `source` so every offset maps back to a line, but string
  // and comment bodies are blanked out. Rules matching on `code` therefore see structure only.
  const code = source.split("");
  /** @type {Literal[]} */
  const literals = [];
  /** @type {Comment[]} */
  const comments = [];
  const blank = (from, to) => {
    for (let k = from; k < to && k < code.length; k += 1) if (code[k] !== "\n") code[k] = " ";
  };

  let i = 0;
  let lastSignificant = "\n";
  /** @type {number[]} */
  const templateStack = [];

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];

    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      comments.push({ start: i, end: stop, value: source.slice(i + 2, stop) });
      blank(i, stop);
      i = stop;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      comments.push({ start: i, end: stop, value: source.slice(i + 2, stop - 2) });
      blank(i, stop);
      i = stop;
      continue;
    }
    if (char === '"' || char === "'") {
      let j = i + 1;
      while (j < source.length && source[j] !== char) {
        if (source[j] === "\\") j += 1;
        if (source[j] === "\n") break;
        j += 1;
      }
      literals.push({ start: i, end: j + 1, value: source.slice(i + 1, j), template: false });
      blank(i + 1, j);
      lastSignificant = char;
      i = j + 1;
      continue;
    }
    if (char === "`") {
      // Template literals nest: `a${ `b` }c`. Track the interpolation depth so the closing
      // backtick of an inner literal is not mistaken for the outer one.
      let j = i + 1;
      let depth = 0;
      while (j < source.length) {
        if (source[j] === "\\") { j += 2; continue; }
        if (source[j] === "$" && source[j + 1] === "{") { depth += 1; j += 2; continue; }
        if (source[j] === "}" && depth > 0) { depth -= 1; j += 1; continue; }
        if (source[j] === "`" && depth === 0) break;
        j += 1;
      }
      literals.push({ start: i, end: j + 1, value: source.slice(i + 1, j), template: true });
      blank(i + 1, j);
      lastSignificant = "`";
      i = j + 1;
      continue;
    }
    if (char === "/" && REGEX_PRECEDERS.has(lastSignificant)) {
      let j = i + 1;
      let inClass = false;
      while (j < source.length) {
        if (source[j] === "\\") { j += 2; continue; }
        if (source[j] === "[") inClass = true;
        else if (source[j] === "]") inClass = false;
        else if (source[j] === "/" && !inClass) break;
        else if (source[j] === "\n") { j = i; break; }
        j += 1;
      }
      if (j > i) {
        literals.push({ start: i, end: j + 1, value: source.slice(i + 1, j), template: false });
        blank(i + 1, j);
        i = j + 1;
        lastSignificant = "/";
        continue;
      }
    }
    if (!/\s/.test(char)) lastSignificant = char;
    i += 1;
  }
  void templateStack;
  return { code: code.join(""), literals, comments };
}

/**
 * Class and method boundaries, resolved by brace matching on masked code so that a `{` inside a
 * string or comment cannot shift the scope.
 * @param {string} code
 * @returns {MethodScope[]}
 */
function findMethods(code, comments) {
  /** @type {MethodScope[]} */
  const methods = [];
  const classRanges = [];
  const classPattern = /\bclass\s+([\w$]+)/g;
  for (let match = classPattern.exec(code); match; match = classPattern.exec(code)) {
    const open = code.indexOf("{", match.index);
    if (open === -1) continue;
    classRanges.push({ name: match[1], start: open, end: matchBrace(code, open) });
  }

  const methodPattern =
    /(^|[\n;{}])([ \t]*)((?:(?:public|private|protected|static|readonly|override|abstract|declare)\s+)*)(?:(async)\s+)?(?:(get|set)\s+)?([#\w$]+)\s*(?:<[^>(]*>)?\s*\(/gm;
  for (let match = methodPattern.exec(code); match; match = methodPattern.exec(code)) {
    const [, , , modifiers, isAsync, , rawName] = match;
    const name = rawName;
    if (RESERVED.has(name)) continue;
    const signatureEnd = closeParen(code, match.index + match[0].length - 1);
    let bodyOpen = code.indexOf("{", signatureEnd);
    // `helper(x);` starts a line exactly as a method does, but no body follows it.
    if (bodyOpen === -1 || /[;()}=]/.test(code.slice(signatureEnd, bodyOpen))) continue;
    // A brace inside the return type, `Promise<{ id: string }>`, does not open the body either.
    while (bodyOpen !== -1 && /^\s*[>\]|&,]/.test(code.slice(matchBrace(code, bodyOpen), matchBrace(code, bodyOpen) + 40))) {
      bodyOpen = code.indexOf("{", matchBrace(code, bodyOpen));
    }
    if (bodyOpen === -1) continue;
    const end = matchBrace(code, bodyOpen);
    const enclosing = classRanges.find((range) => bodyOpen > range.start && bodyOpen < range.end);
    // A doc comment immediately above counts too: `/** @private */` is how JS marks intent
    // when there is no `private` keyword and the `#` sigil is unwanted.
    const declarationStart = match.index + match[1].length;
    const docComment = comments.find(
      (c) => c.end <= declarationStart && code.slice(c.end, declarationStart).trim() === "",
    );
    methods.push({
      name,
      isPrivate:
        name.startsWith("#") ||
        name.startsWith("_") ||
        /\b(private|protected)\b/.test(modifiers) ||
        /@private|@internal/i.test(docComment?.value ?? ""),
      isAsync: isAsync !== undefined,
      start: match.index,
      body: bodyOpen,
      end,
      className: enclosing?.name ?? null,
    });
  }
  return methods;
}

const RESERVED = new Set([
  "if", "for", "while", "switch", "catch", "return", "function", "typeof", "await", "else",
  "do", "throw", "new", "super", "import", "require", "constructor", "with", "yield", "void",
  "delete", "in", "of", "as", "instanceof",
]);

/** The source with its comments blanked out, for a reader that wants only what is switched on. */
export function withoutComments(source) {
  return tokenize(source).comments.reduce((rest, c) => rest.slice(0, c.start) + " ".repeat(c.end - c.start) + rest.slice(c.end), source);
}

/** @param {string} code @param {number} open index of `{` */
export function matchBrace(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return code.length;
}

/** @param {string} code @param {number} open index of `(` */
export function closeParen(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === "(") depth += 1;
    else if (code[i] === ")") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return open + 1;
}

/**
 * @param {string} source
 * @returns {import("./tokenize.js").Tokenized}
 */
export function tokenize(source) {
  const { code, literals, comments } = scan(source);
  const lineStarts = [0];
  for (let i = 0; i < source.length; i += 1) if (source[i] === "\n") lineStarts.push(i + 1);
  const lines = source.split("\n");

  return {
    source,
    code,
    literals,
    comments,
    methods: findMethods(code, comments),
    /** @param {number} offset @returns {number} 1-based line */
    lineAt(offset) {
      let low = 0;
      let high = lineStarts.length - 1;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (lineStarts[mid] <= offset) low = mid;
        else high = mid - 1;
      }
      return low + 1;
    },
    /** @param {number} line 1-based */
    lineText(line) {
      return lines[line - 1] ?? "";
    },
    /** @param {number} offset */
    methodAt(offset) {
      return this.methods.filter((m) => offset >= m.start && offset < m.end).sort((a, b) => b.start - a.start)[0] ?? null;
    },
  };
}
