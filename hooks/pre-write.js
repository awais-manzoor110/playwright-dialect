#!/usr/bin/env node
// Claude Code PreToolUse hook: checks the content a write is ABOUT to produce, and blocks the
// write if it would violate an invariant. This is the difference between an agent that learns
// the rule before the file lands and one that has to be told afterwards.
//
// Wire it with:  node <kit>/init.js <project> --hook
// or by hand, in ~/.claude/settings.json or a project's .claude/settings.local.json:
//
//   { "hooks": { "PreToolUse": [ { "matcher": "Write|Edit",
//       "hooks": [ { "type": "command", "command": "node <kit>/hooks/pre-write.js" } ] } ] } }
//
// Contract: the hook receives the tool call as JSON on stdin. Exit 2 blocks the call and feeds
// stderr back to the agent; exit 0 allows it. Any internal failure exits 0 — a broken check
// must never wedge the session.

import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { analyse, classify } from "../checks/lib/rules.js";
import { matcherFor } from "../checks/lib/spec-pattern.js";

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

/** Reconstruct the file content this tool call would produce. */
function projectedContent(toolName, input) {
  const filePath = input.file_path ?? input.filePath ?? "";
  if (!filePath) return null;

  if (toolName === "Write") {
    return { filePath, source: input.content ?? "" };
  }
  let current = "";
  try {
    current = readFileSync(filePath, "utf8");
  } catch {
    current = "";
  }
  const edits = Array.isArray(input.edits) ? input.edits : [{ old_string: input.old_string, new_string: input.new_string }];
  let next = current;
  for (const edit of edits) {
    if (typeof edit?.new_string !== "string") continue;
    if (typeof edit.old_string === "string" && edit.old_string.length > 0 && next.includes(edit.old_string)) {
      next = edit.replace_all ? next.split(edit.old_string).join(edit.new_string) : next.replace(edit.old_string, edit.new_string);
    } else if (current === "") {
      next = edit.new_string;
    }
  }
  return { filePath, source: next };
}

try {
  const raw = readStdin();
  if (!raw.trim()) process.exit(0);
  const payload = JSON.parse(raw);
  const toolName = payload.tool_name ?? payload.toolName ?? "";
  if (!/^(Write|Edit|MultiEdit)$/.test(toolName)) process.exit(0);

  const projected = projectedContent(toolName, payload.tool_input ?? payload.toolInput ?? {});
  if (!projected) process.exit(0);
  // The project's own testMatch, found by walking up from the file being written — otherwise a
  // suite that names its tests anything but *.spec.* is never checked at all.
  const { isSpec } = matcherFor(dirname(projected.filePath));
  if (classify(projected.filePath, projected.source, isSpec) === null) process.exit(0);

  const findings = analyse({ ...projected, isSpecPath: isSpec });
  const errors = findings.filter((f) => f.severity === "error");
  const warnings = findings.filter((f) => f.severity === "warning");

  if (errors.length > 0) {
    const lines = errors.map((f) => `  line ${f.line} [${f.rule}] ${f.message}`);
    process.stderr.write(
      `playwright-dialect blocked this write — ${errors.length} invariant violation(s) in ${projected.filePath}:\n${lines.join("\n")}\n\nFix these in the content you are writing, then write again.\n`,
    );
    process.exit(2);
  }
  if (warnings.length > 0) {
    process.stdout.write(`playwright-dialect: ${warnings.map((f) => `line ${f.line} ${f.rule}`).join("; ")}\n`);
  }
  process.exit(0);
} catch (error) {
  // A broken check must never wedge the session — but make the failure findable.
  if (process.env.PLAYWRIGHT_DIALECT_HOOK_DEBUG) process.stderr.write(`pre-write hook error: ${error?.stack ?? error}\n`);
  process.exit(0);
}
