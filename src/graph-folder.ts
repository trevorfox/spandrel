/**
 * The limits of a graph: its own folder. A symbolic link in it can point
 * anywhere on the machine, and a path from a tool can hold `..`. Whatever reads
 * or writes a file of a graph asks here first.
 */
import fs from "node:fs";
import path from "node:path";

/** Says why, and not where a link goes. */
export const LEADS_OUTSIDE = "it leads outside the graph's folder";

/**
 * Where `file` really is. What does not exist yet is taken as written, below the
 * nearest folder that does. Null for a link that goes nowhere or in circles.
 */
function realPath(file: string): string | null {
  const missing: string[] = [];
  let at = path.resolve(file);
  for (;;) {
    try {
      // `native` also settles letter case where the disk ignores it.
      return path.join(fs.realpathSync.native(at), ...missing);
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      const above = path.dirname(at);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || above === at || isLink(at)) return null;
      missing.unshift(path.basename(at));
      at = above;
    }
  }
}

const isLink = (p: string) => fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

/**
 * The real path of `file`, or null if that is not in `rootDir`. Both may be
 * links. Open the path this returns, not the one you asked about.
 */
export function realPathInside(rootDir: string, file: string): string | null {
  const [root, real] = [realPath(rootDir), realPath(file)];
  if (root === null || real === null) return null;
  const below = path.relative(root, real);
  return below === ".." || below.startsWith(`..${path.sep}`) || path.isAbsolute(below) ? null : real;
}

/** Throws before a page is changed in a place that is not in the graph's folder. */
export function assertInside(rootDir: string, file: string, page: string): void {
  if (realPathInside(rootDir, file) === null) throw new Error(`${page} cannot be changed: ${LEADS_OUTSIDE}`);
}
