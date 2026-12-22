/**
 * Not run with tsx: its `keepNames` wraps in-page functions in `__name()`, which the page lacks.
 * CJS because an ESM bundle breaks the `require()` calls of typescript, sentry and isomorphic-git.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildSync } from "esbuild";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const { metafile } = buildSync({
  entryPoints: [path.join(root, "scripts", "assessment-worker-drain.ts")],
  outfile: path.join(root, "dist", "worker", "assessment-worker-drain.cjs"),
  bundle: true,
  metafile: true,
  platform: "node",
  format: "cjs",
  keepNames: false,
  conditions: ["react-server"],
  alias: { "@": path.join(root, "src") },
  // These break when bundled: they resolve files from their own folder or use dynamic `require()`.
  external: [
    "chromium-bidi",
    "chromium-bidi/*",
    "playwright-core",
    "typescript",
    "@sentry/*",
    "isomorphic-git",
    "html-validate",
    "pg-native",
  ],
  logLevel: "warning",
});

// Login and page code needs the Next.js runtime: here it crashes as soon as a job loads it.
const pageOnly = Object.keys(metafile.inputs).filter((file) =>
  /(?:^|\/)node_modules\/(?:next|next-auth)\/|^src\/(?:auth\.ts|components\/)/.test(
    file,
  ),
);
if (pageOnly.length > 0) {
  throw new Error(
    `[worker:build] the worker must not include page or login code: ${pageOnly.slice(0, 5).join(", ")}`,
  );
}

console.log("[worker:build] bundled dist/worker/assessment-worker-drain.cjs");

const bundled = fs.readFileSync(
  path.join(root, "dist", "worker", "assessment-worker-drain.cjs"),
  "utf8",
);
if (bundled.includes("__name(")) {
  throw new Error(
    "[worker:build] bundle contains __name( — probe sources would fail in-page",
  );
}
