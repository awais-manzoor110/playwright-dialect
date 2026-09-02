// Shared file discovery. Lives in its own module so importing it never executes a CLI.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { CODE_FILE } from "./rules.js";

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "coverage", ".next", ".nuxt", ".svelte-kit",
  "playwright-report", "test-results", ".turbo", ".cache", "vendor", "__snapshots__",
]);

/** @param {string} target @param {string[]} acc @returns {string[]} */
export function walk(target, acc = []) {
  let stat;
  try {
    stat = statSync(target);
  } catch {
    return acc;
  }
  if (stat.isFile()) {
    if (CODE_FILE.test(target)) acc.push(target);
    return acc;
  }
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const full = join(target, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      walk(full, acc);
    } else if (CODE_FILE.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}
