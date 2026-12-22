# TODO

Open work only; shipped work lives in `git log`. Last reviewed 2026-12-22.

**Next:** the second whole-repo review, 2026-12-22 (nothing fixed yet): [`TODO-AUDIT.md`](./TODO-AUDIT.md). Start with B1, then A1 to A4.

## Dependencies

- [ ] **`@typescript-eslint/*` held at `~8.72.2`** (`overrides` + `analysis-core`): 8.73+ imports `@typescript/native`
      (still so in 8.77, checked 2026-12-22),
      which breaks the Turbopack build. Retry when it resolves or the parser leaves the web graph.
- [ ] **ESLint 9 → 10.** Ignored in `.github/dependabot.yml` until the plugins `eslint-config-next` pulls in
      accept it; remove the ignore entry then.
- [ ] **`next-auth@5` beta**, pinned exactly. Move to stable when it ships.
- [ ] **Overrides to drop** once the parents ask for fixed versions: `minimatch` (`@typescript-eslint/typescript-estree`),
      `glob` (`linkinator`), `zod` (`@vercel/cli-config`). They clear every open `npm audit` advisory.
