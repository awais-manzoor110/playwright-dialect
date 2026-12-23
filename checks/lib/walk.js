// Shared file discovery. Lives in its own module so importing it never executes a CLI.
import { existsSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { CODE_FILE } from "./rules.js";

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "coverage", ".next", ".nuxt", ".svelte-kit",
  "playwright-report", "test-results", ".turbo", ".cache", "vendor", "__snapshots__",
]);

/** @param {string} path a link counts as what it leads to, which may be nothing */
function kindOf(path) {
  try {
    return statSync(path).isFile() ? "file" : "folder";
  } catch {
    return null;
  }
}

/** Where a write to this path would end up, following links, also one that leads to nothing yet. */
function destination(path, hops = 0) {
  const parent = dirname(path);
  if (parent === path) return path;
  const here = join(destination(parent, hops), basename(path));
  try {
    return hops > 40 ? here : destination(resolve(dirname(here), readlinkSync(here)), hops + 1);
  } catch {
    return here; // not a link
  }
}

/**
 * A repository can hold a link that looks like a file of its own and leads to, say, a shell profile. Nothing the
 * kit writes may follow one out of the repository, or out of the project when it is not in one.
 * @param {string} root the project @param {string} path
 */
export function leadsOutside(root, path) {
  const project = realpathSync(root);
  let edge = project;
  while (!existsSync(join(edge, ".git")) && dirname(edge) !== edge) edge = dirname(edge);
  const way = relative(existsSync(join(edge, ".git")) ? edge : project, destination(resolve(path)));
  return isAbsolute(way) || /^\.\.(?:[\\/]|$)/.test(way);
}

/** @param {string} target @param {string[]} acc @returns {string[]} */
export function walk(target, acc = []) {
  const kind = kindOf(target);
  if (kind === null) return acc;
  if (kind === "file") {
    if (CODE_FILE.test(target)) acc.push(target);
    return acc;
  }
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const full = join(target, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      walk(full, acc);
    } else if (CODE_FILE.test(entry.name) && (entry.isFile() || kindOf(full) === "file")) {
      acc.push(full);
    }
  }
  return acc;
}
