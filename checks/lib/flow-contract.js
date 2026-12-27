// Reads a flow contract: the Markdown file that says what a user flow promises, before any test
// exists. verify-flow.js holds the tests to it, so whatever is missing or vague here is an error
// here, not a surprise there. The shape is shown in templates/flow-contract.md.

import { normalise, partOf } from "./flow-rules.js";

const HEADER = ["Who", "Goal"];
const FIELDS = ["Do", "See", "Lasts", "Request", "Catches"];
/** What a scenario expects of its request, when that is not simply "it works". */
const MODES = ["once", "refused", "read-only", "never sent"];
/** Two things have to come of the request: `(with payment)`, by the name the app's replies give it. */
const WITH = "with <field>";
/** The one section that is no scenario: what was left out, and why. */
const LEFT_OUT = /^not tested$/i;
/** Under **Lasts:**, when there is nothing to find later. */
const NOTHING = /^(?:(?:none|nothing|n\/a)\b|-$)/i;
/** Under **Backend:**, when the page shows all there is to it. "None of the pages show it" is something else. */
const NOT_NEEDED = /^(?:none|n\/a|-)(?:[.,:;]|$)/i;
/** A file or a link has to follow: "to be checked by a backend test" names none. */
const NAMED_TEST = /\bchecked by:?\s+`?[^\s`]*[./][^\s`]+/i;
const EMPTY = /^(?:<.*>|tbd|todo|\?+|\.{3}|…)?$/is;

/**
 * `POST /api/orders (once)` → the request to break, and what the scenario says about it.
 * @param {string} text
 * @returns {{ key: string | null, mode: string } | null} null when it cannot be read
 */
export function parseRequest(text) {
  const plain = text.replaceAll("`", "").trim();
  if (/^none\b/i.test(plain)) return { key: null, mode: "none" };
  const [, method, path, query = "", operation = "", mode = ""] =
    /^([A-Z]+) +(?:https?:\/\/[^/\s]+)?(\/[^\s?(]*)(\?[^\s(]*)?( +\w+)?(?: *\(([^)]*)\))?\.?$/.exec(plain) ?? [];
  if (!path || (mode && !MODES.includes(mode) && !partOf(mode))) return null;
  if ((mode === "once" || partOf(mode)) && method === "GET") return null; // only a save can happen twice, or by halves
  return { key: `${normalise(`${method} ${path}`)}${query}${operation.replace(/ +/, " ")}`, mode };
}

/** Letter case and spacing are no part of a title. */
const fold = (text) => text.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The scenario a test belongs to: the one whose title its own title contains. The project keeps its
 * way of titling, ids and tags included. The longest one wins, so "places an order" does not claim
 * the test for "places an order twice".
 * @param {string} title @param {{ title: string }[]} scenarios
 */
export const scenarioOf = (title, scenarios) =>
  scenarios.filter((s) => fold(title).includes(fold(s.title))).sort((a, b) => b.title.length - a.title.length)[0] ?? null;

/**
 * @param {string} source
 * @returns {{ title: string, scenarios: any[], problems: { line: number, message: string }[], warnings: string[] }}
 */
export function parseContract(source) {
  /** @type {any[]} */
  const sections = [{ title: "", line: 1, fields: {} }];
  let field = null;
  // Comments go, but their lines stay, so that every line number still fits the file.
  const lines = source.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, "")).split(/\r?\n/);
  for (const [index, text] of lines.entries()) {
    const [, marks, heading] = /^(#{1,2})\s+(?:\d+[.)]\s+)?(.*?)\s*$/.exec(text) ?? [];
    const [, name, value] = /^\s*(?:[-*]\s+)?\*\*(\w+):?\*\*:?\s*(.*)$/.exec(text) ?? [];
    if (marks === "#") {
      Object.assign(sections[0], { title: heading, line: index + 1 });
    } else if (marks) {
      sections.push({ title: heading, line: index + 1, fields: {} });
      field = null;
    } else if (name) {
      field = name;
      sections.at(-1).fields[name] = value;
    } else if (field) {
      sections.at(-1).fields[field] += `\n${text.trim()}`;
    }
  }

  const problems = [];
  const complain = (line, message) => problems.push({ line, message });
  const [header, ...rest] = sections;
  const require = (section, names) => {
    for (const name of names) {
      section.fields[name] = (section.fields[name] ?? "").trim();
      if (EMPTY.test(section.fields[name])) complain(section.line, `"${section.title || "the contract"}" does not say **${name}:**`);
    }
  };
  if (EMPTY.test(header.title)) complain(1, "it has no title: start with `# <the flow>`");
  require(header, HEADER);

  const scenarios = rest.filter((s) => !LEFT_OUT.test(s.title));
  if (scenarios.length === 0) complain(header.line, "it has no scenarios: add a `## <what the test proves>` for each");
  const titles = new Set();
  const warnings = [];
  for (const scenario of scenarios) {
    const { title, line, fields } = scenario;
    if (EMPTY.test(title)) complain(line, "a scenario has no title");
    else if (titles.has(fold(title))) complain(line, `"${title}" is there twice, so no test could be told apart`);
    titles.add(fold(title));
    require(scenario, FIELDS);
    scenario.request = parseRequest(fields.Request);
    if (scenario.request === null) {
      if (!EMPTY.test(fields.Request)) {
        complain(line, `"${title}" has a request that cannot be read: "${fields.Request}". Write "POST /api/orders", with (${[...MODES, WITH].join("), (")}) after it if that applies, or "none". Only a save can be (once) or (${WITH}).`);
      }
      continue;
    }
    const { key, mode } = scenario.request;
    const saves = key !== null && !key.startsWith("GET ") && (["", "once"].includes(mode) || partOf(mode) !== null);
    scenario.lasts = !NOTHING.test(fields.Lasts);
    if (saves && !scenario.lasts) {
      complain(line, `"${title}" saves something, so **Lasts:** has to say where the result can still be found afterwards`);
    }
    const backend = (fields.Backend ?? "").replace(/\s+/g, " ").trim();
    if (EMPTY.test(backend)) {
      if (partOf(mode)) warnings.push(`"${title}" saves two things at once. Say under **Backend:** what a page cannot show of that, such as the payment record, or "none".`);
    } else if (!NOT_NEEDED.test(backend) && !NAMED_TEST.test(backend)) {
      warnings.push(`"${title}" can only be proven on screen. It names no backend test yet for this: ${backend}`);
    }
  }
  if (!scenarios.some((s) => ["once", "refused", "never sent"].includes(s.request?.mode))) {
    warnings.push("Every scenario is one where all goes well. Add what a user runs into: a refusal, a double click, a mistake in the form.");
  }
  return { title: header.title, scenarios, problems, warnings };
}
