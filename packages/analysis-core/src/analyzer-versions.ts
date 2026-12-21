import { createRequire } from "node:module";
import path from "node:path";

// `import.meta.url` first, then the workspace root: on Vercel only the traced tree has optional deps,
// and the esbuild worker bundle has no `import.meta`.
const require = createRequire(
  typeof import.meta.url === "string" && import.meta.url.length > 0
    ? import.meta.url
    : path.join(process.cwd(), "package.json"),
);

function versionFromPackageJson(pkgJsonPath: string): string | undefined {
  try {
    const version = require(pkgJsonPath).version as string;
    return version.length > 0 ? version : undefined;
  } catch {
    return undefined;
  }
}

export function htmlValidatePackageVersion(): string | undefined {
  return versionFromPackageJson("html-validate/package.json");
}

export function axeCorePackageVersion(): string | undefined {
  return versionFromPackageJson("axe-core/package.json");
}
