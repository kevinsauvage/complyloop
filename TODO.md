# TODO

Open work only; shipped work lives in `git log`. Last reviewed 2026-11-15.

Whole-repo audit findings (bugs, security, performance, cleanup): [`TODO-AUDIT.md`](./TODO-AUDIT.md).

## Dependencies

- [ ] **`@typescript-eslint/*` held at `~8.72.2`** (`overrides` + `analysis-core`): 8.73+ imports `@typescript/native`,
      which breaks the Turbopack build. Retry when it resolves or the parser leaves the web graph.
- [ ] **ESLint 9 → 10.** Ignored in `.github/dependabot.yml` until the plugins `eslint-config-next` pulls in
      accept it; remove the ignore entry then.
- [ ] **`next-auth@5` beta**, pinned exactly. Move to stable when it ships.
- [ ] **Moderate advisories, none with a safe fix:** `minimatch` through `@typescript-eslint/parser` and `glob`
      through `linkinator` (both are runtime dependencies of `@complyloop/analysis-core`, which lints and
      link-checks the audited repository), `vitest` (dev). npm's proposed fixes are downgrades.
