# TODO

Open work only; shipped work lives in `git log`. Last reviewed 2026-12-22.

Whole-repo audit findings (bugs, security, performance, cleanup): [`TODO-AUDIT.md`](./TODO-AUDIT.md).

## Dependencies

- [ ] **`@typescript-eslint/*` held at `~8.72.2`** (`overrides` + `analysis-core`): 8.73+ imports `@typescript/native`
      (still so in 8.77, checked 2026-12-22),
      which breaks the Turbopack build. Retry when it resolves or the parser leaves the web graph.
- [ ] **ESLint 9 → 10.** Ignored in `.github/dependabot.yml` until the plugins `eslint-config-next` pulls in
      accept it; remove the ignore entry then.
- [ ] **`next-auth@5` beta**, pinned exactly. Move to stable when it ships.
- [ ] **Overrides to drop** once the parents ask for fixed versions: `minimatch` (`@typescript-eslint/typescript-estree`),
      `glob` (`linkinator`), `zod` (`@vercel/cli-config`). They clear every open `npm audit` advisory.
