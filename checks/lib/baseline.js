// What git remembers of a file, so a check can tell what a change added from what was there before.

import { spawnSync } from "node:child_process";
import { join, posix, relative, resolve, sep } from "node:path";

/**
 * @param {string} cwd anywhere inside the repository
 * @param {string} [ref] compare with the point where the work left this branch or commit
 * @returns {{ commit: string | undefined, changed: () => string[], before: (file: string) => string } | null}
 *   null outside a repository; `commit` is undefined when git does not know `ref`
 */
export function baseline(cwd, ref = "HEAD") {
  const git = (...args) => {
    // Without the lock, a check running next to the agent's own git command cannot get in its way.
    const run = spawnSync("git", ["--no-optional-locks", ...args], { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
    return run.status === 0 ? run.stdout : null;
  };
  const place = git("rev-parse", "--show-prefix", "--show-cdup");
  if (place === null) return null;
  const [prefix, up] = place.split("\n");
  const commit = git("merge-base", ref, "HEAD")?.trim() || undefined;

  /** @type {Map<string, string> | undefined} new path → the one it had, so moving a file adds nothing */
  let moved;
  const renames = () => {
    const parts = (git("diff", "--find-renames", "--diff-filter=R", "--name-status", "-z", commit) ?? "").split("\0");
    const found = new Map();
    for (let i = 0; i + 2 < parts.length; i += 3) found.set(parts[i + 2], parts[i + 1]);
    return found;
  };

  return {
    commit,
    /** Everything that differs from the last commit, new files included. */
    changed: () =>
      (git("status", "--porcelain", "--no-renames", "--untracked-files=all", "-z") ?? "")
        .split("\0").filter(Boolean).map((entry) => join(cwd, up, entry.slice(3))),
    /** The file as it was, or "" when it did not exist. */
    before(file) {
      if (!commit) return "";
      moved ??= renames();
      const path = posix.join(prefix, relative(cwd, resolve(cwd, file)).split(sep).join("/"));
      return git("show", `${commit}:${moved.get(path) ?? path}`) ?? "";
    },
  };
}
