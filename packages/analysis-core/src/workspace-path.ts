import path from "node:path";

/** Rejects traversal outside the workspace (`../etc/passwd`). */
export function resolveInside(rootPath: string, relativePath: string): string {
  const root = path.resolve(rootPath);
  const resolved = path.resolve(root, relativePath);
  if (resolved === root || resolved.startsWith(`${root}${path.sep}`)) {
    return resolved;
  }
  throw new Error(`Path escapes project root: ${relativePath}`);
}
