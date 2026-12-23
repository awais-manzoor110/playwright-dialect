#!/usr/bin/env node
// Claude Code hook: holds what an agent writes to the invariants, however it writes it.
//
//   When asked for tests      the agent is reminded to build no more than it takes. That goes again when an
//                             agent in the background reports, so also between the plan and the tests.
//   Before Write and Edit     the content the call is ABOUT to produce is checked, and the call is
//                             blocked if that adds a violation. This is the difference between an
//                             agent that learns the rule before the file lands and one that has to
//                             be told afterwards.
//   Before a commit or push   the user is asked, because nothing leaves the working tree unreviewed.
//   After a shell command     nothing can be blocked any more, so the files it changed are checked
//   or an MCP tool            on disk and the agent is told what to fix.
//
// Only what the agent adds counts. A file that already breaks a rule can still be edited, or an
// old suite could never be repaired one line at a time.
//
// Wire it with:  node <kit>/init.js <project>
// or by hand, in ~/.claude/settings.json or a project's .claude/settings.local.json:
//
//   { "hooks": {
//       "UserPromptSubmit":   [ { "hooks": [ { "type": "command", "command": "node", "args": ["<kit>/hooks/pre-write.js"] } ] } ],
//       "PreToolUse":         [ { "matcher": "Write|Edit|Bash", "hooks": [ { "type": "command", "command": "node", "args": ["<kit>/hooks/pre-write.js"] } ] } ],
//       "PostToolUse":        [ { "matcher": "Bash|mcp__.*", "hooks": [ …the same… ] } ],
//       "PostToolUseFailure": [ { "matcher": "Bash|mcp__.*", "hooks": [ …the same… ] } ] } }
//
// Contract: the hook receives the tool call as JSON on stdin. Exit 2 blocks the call, or after the
// fact only reports, and feeds stderr back to the agent; exit 0 allows it. Any internal failure
// exits 0 — a broken check must never wedge the session.

import { readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { baseline } from "../checks/lib/baseline.js";
import { CODE_FILE, analyse, classify, newFindings } from "../checks/lib/rules.js";
import { matcherFor } from "../checks/lib/spec-pattern.js";

/** Covers the time this hook takes to start, and file systems that round their timestamps. */
const SLACK_MS = 2_000;
const LISTED = 20;

function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/**
 * A command that commits, pushes or opens or merges a pull request, with git's own options in between.
 * ponytail: reads the command's text, so a script or an alias that commits gets by. A git pre-commit hook would catch
 * those, but it would stop the user's own commits as well.
 */
const PUBLISHES = /\bgit(?:\.exe)?(?:\s+(?:-[Cc]|--(?:git-dir|work-tree|namespace))\s+(?:"[^"]*"|'[^']*'|[^\s"'])+|\s+-(?![Cc]\s)(?:"[^"]*"|'[^']*'|[^\s"'])+)*\s+(?:commit|push)(?![\w-])|\bgh\s+pr\s+(?:create|merge)\b/;

/** A prompt that may well end in a test being written. One too many costs a few words, so it is read generously. */
const ABOUT_TESTS = /\b(?:tests?|specs?|e2e|end-to-end|playwright|page ?objects?|prove-flow|flow-(?:planner|verifier))\b/i;
/** Short, because it comes with every such prompt. The whole of it is in the playwright-authoring skill. */
const NO_MORE_THAN_IT_TAKES =
  "playwright-dialect: if this ends in writing tests, write the least that proves them. Use the page object, fixture or helper that is there before adding one, and add only what a test calls today: no base class, wrapper or option for later. Never save on what proves it: the assertions with their whole value, the second look after a reload, test data of its own.";

/** @typedef {{ filePath: string, source: string, before: () => string }} Change */

/** The file content this tool call would produce. @returns {Change[]} */
function proposed(toolName, input) {
  const filePath = input.file_path ?? input.filePath ?? "";
  if (!filePath) return [];

  const current = read(filePath);
  if (toolName === "Write") return [{ filePath, source: input.content ?? "", before: () => current }];
  const edits = Array.isArray(input.edits) ? input.edits : [{ old_string: input.old_string, new_string: input.new_string }];
  let next = current;
  for (const edit of edits) {
    if (typeof edit?.new_string !== "string") continue;
    if (typeof edit.old_string === "string" && edit.old_string.length > 0 && next.includes(edit.old_string)) {
      // A function, because `$'` and `$&` in the new text would otherwise be read as patterns.
      next = edit.replace_all ? next.split(edit.old_string).join(edit.new_string) : next.replace(edit.old_string, () => edit.new_string);
    } else if (current === "") {
      next = edit.new_string;
    }
  }
  return [{ filePath, source: next, before: () => current }];
}

/** The files that changed while the tool ran, compared with the last commit. @returns {Change[]} */
function written({ cwd = process.cwd(), duration_ms: ran = 120_000 }) {
  const repository = baseline(cwd);
  const since = Date.now() - ran - SLACK_MS;
  return (repository?.changed() ?? [])
    .filter((file) => CODE_FILE.test(file) && (statSync(file, { throwIfNoEntry: false })?.ctimeMs ?? 0) >= since)
    .map((filePath) => ({ filePath, source: read(filePath), before: () => repository.before(filePath) }));
}

try {
  const raw = read(0);
  if (!raw.trim()) process.exit(0);
  const payload = JSON.parse(raw);
  const event = payload.hook_event_name ?? "PreToolUse";
  const toolName = payload.tool_name ?? payload.toolName ?? "";
  const afterwards = event.startsWith("PostToolUse");

  if (event === "UserPromptSubmit") {
    if (ABOUT_TESTS.test(payload.prompt ?? "")) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: NO_MORE_THAN_IT_TAKES } }));
    }
    process.exit(0);
  }

  if (!afterwards && PUBLISHES.test(((payload.tool_input ?? payload.toolInput ?? {}).command ?? "").replace(/\\\r?\n/g, " "))) {
    const permissionDecisionReason = "playwright-dialect: nothing is committed or pushed before you have reviewed it. Have you looked at the changes?";
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, permissionDecision: "ask", permissionDecisionReason } }));
    process.exit(0);
  }

  /** @type {Change[]} */
  let changes = [];
  if (afterwards) changes = written(payload);
  else if (/^(Write|Edit|MultiEdit)$/.test(toolName)) changes = proposed(toolName, payload.tool_input ?? payload.toolInput ?? {});

  const added = changes.flatMap(({ filePath, source, before }) => {
    // The project's own testMatch, found by walking up from the file being written — otherwise a
    // suite that names its tests anything but *.spec.* is never checked at all.
    const kind = classify(filePath, source, matcherFor(dirname(filePath)).isSpec);
    const findings = analyse({ filePath, source, kind });
    return findings.length === 0 ? [] : newFindings(analyse({ filePath, source: before(), kind }), findings);
  });
  const errors = added.filter((f) => f.severity === "error");
  const list = (findings) =>
    findings.slice(0, LISTED).map((f) => `  ${afterwards ? `${f.file}:${f.line}` : `line ${f.line}`} [${f.rule}] ${f.message}`).join("\n") +
    (findings.length > LISTED ? `\n  … and ${findings.length - LISTED} more` : "");

  if (errors.length > 0) {
    process.stderr.write(
      afterwards
        ? `playwright-dialect: ${errors.length} invariant violation(s) in files that changed during this command and are not in the last commit:\n${list(errors)}\n\nThe files are already written, so fix them there.\n`
        : `playwright-dialect blocked this write — it adds ${errors.length} invariant violation(s) to ${changes[0].filePath}:\n${list(errors)}\n\nFix these in the content you are writing, then write again.\n`,
    );
    process.exit(2);
  }
  if (added.length > 0) {
    // Plain text on stdout never reaches the agent from these events; this field does.
    const additionalContext = `playwright-dialect let this through, with ${added.length} thing(s) to look at${afterwards ? "" : ` in ${changes[0].filePath}`}:\n${list(added)}`;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext } }));
  }
  process.exit(0);
} catch (error) {
  // A broken check must never wedge the session — but make the failure findable.
  if (process.env.PLAYWRIGHT_DIALECT_HOOK_DEBUG) process.stderr.write(`pre-write hook error: ${error?.stack ?? error}\n`);
  process.exit(0);
}
