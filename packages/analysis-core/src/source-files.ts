import fs from "node:fs";
import path from "node:path";

const IGNORED_DIRECTORIES = [
  "node_modules",
  ".next",
  ".git",
  "dist",
  "out",
  "__tests__",
  "__mocks__",
];

/** Scanning tests and stories reports fixtures as product defects. */
const NON_SHIPPED_FILE = /\.(?:test|spec|stories|story)\.[cm]?[jt]sx?$/;

export type SourceExtensionSet = "jsx" | "script";

const EXTENSIONS: Record<SourceExtensionSet, ReadonlySet<string>> = {
  jsx: new Set(["tsx", "jsx"]),
  script: new Set(["tsx", "jsx", "ts", "js"]),
};

function matchesSourceSet(
  relativePath: string,
  extensions: SourceExtensionSet,
): boolean {
  const segments = relativePath.split(path.sep);
  const basename = segments[segments.length - 1] ?? "";
  if (segments.some((segment) => segment.startsWith("."))) return false;
  // Directory ignores do not apply to a root file sharing the name (`dist.ts` is a source).
  if (
    segments
      .slice(0, -1)
      .some((segment) => IGNORED_DIRECTORIES.includes(segment))
  ) {
    return false;
  }
  if (NON_SHIPPED_FILE.test(basename)) return false;
  const dot = basename.lastIndexOf(".");
  if (dot < 0) return false;
  // Case-sensitive like the old glob: `App.TSX` is not a source.
  return EXTENSIONS[extensions].has(basename.slice(dot + 1));
}

function walkSourceFiles(
  rootPath: string,
  extensions: SourceExtensionSet,
): string[] {
  const results: string[] = [];
  const visit = (dir: string, relativeDir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relative = relativeDir
        ? path.join(relativeDir, entry.name)
        : entry.name;
      if (entry.isDirectory()) {
        if (
          entry.name.startsWith(".") ||
          IGNORED_DIRECTORIES.includes(entry.name)
        ) {
          continue;
        }
        visit(path.join(dir, entry.name), relative);
      } else if (entry.isFile() && matchesSourceSet(relative, extensions)) {
        // `isFile()` is lstat-based, so symlinks are skipped — the old
        // `followSymbolicLinks: false`.
        results.push(relative);
      }
    }
  };
  visit(rootPath, "");
  return results;
}

export function listSourceFiles(
  rootPath: string,
  extensions: SourceExtensionSet = "jsx",
): string[] {
  return walkSourceFiles(rootPath, extensions)
    .map((file) => path.join(rootPath, file))
    .sort((a, b) => a.localeCompare(b));
}

/** For paths listed without a checkout (a git tree from the API), always `/`-separated. */
export function isSourceFilePath(
  posixRelativePath: string,
  extensions: SourceExtensionSet = "script",
): boolean {
  return matchesSourceSet(
    posixRelativePath.split("/").join(path.sep),
    extensions,
  );
}

export function hasSourceFiles(
  rootPath: string,
  extensions: SourceExtensionSet = "script",
): boolean {
  return walkSourceFiles(rootPath, extensions).length > 0;
}
