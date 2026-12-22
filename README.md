# ComplyLoop

ComplyLoop checks React, Next.js and TypeScript codebases for accessibility against RGAA 4 and WCAG 2.2. You connect a GitHub repo and it scans the source (custom AST checks plus `eslint-plugin-jsx-a11y`). If you give it your live site URL, it also audits the running pages with Playwright and axe, which catches things a source scan can't, like contrast and reflow.

Each finding says what failed, where, and why it matters. Where a fix can be generated and verified, ComplyLoop opens it as a draft PR. A finding is only closed once a re-run confirms the fix, and every step is recorded in an evidence log you can export.

Live: [complyloop.vercel.app](https://complyloop.vercel.app)

Full product spec: [`compliance-engineering-product-spec.md`](./docs/compliance-engineering-product-spec.md)

Direction: continuous compliance and quality engineering across accessibility,
eco-design, performance and security — see
[`docs/ai/platform-direction.md`](./docs/ai/platform-direction.md). That
document is planned work; this README describes what ships today.

---

## Quick start

Requires Node 24 (`.nvmrc`), npm and Docker.

```bash
npm ci
docker run -d --name complyloop-pg \
  -e POSTGRES_USER=complyloop -e POSTGRES_PASSWORD=complyloop \
  -e POSTGRES_DB=complyloop -p 5433:5432 postgres:16-alpine
cp .env.example .env.local    # set DATABASE_URL, AUTH_*, etc.
npm run db:migrate
npm run dev
```

Open [http://localhost:3000](http://localhost:3000), sign in with GitHub, connect a repo.

| Need                      | Doc                                                    |
| ------------------------- | ------------------------------------------------------ |
| Deploy to staging/prod    | [`docs/vercel.md`](./docs/vercel.md)                   |
| Architecture              | [`docs/ai/architecture.md`](./docs/ai/architecture.md) |
| All docs                  | [`docs/README.md`](./docs/README.md)                   |
| Agent / contributor guide | [`AGENTS.md`](./AGENTS.md)                             |
| Environment variables     | [`.env.example`](./.env.example)                       |

**Local dev:** assessments run **in-process** during `npm run dev`.
**Production (Vercel):** trigger sites only enqueue, then kick the GitHub Actions
`assessment-worker` via `repository_dispatch` (15-min schedule backstop).
No worker process, no Vercel Cron (see [`docs/vercel.md`](./docs/vercel.md)).

---

## GitHub setup

1. Create a [GitHub App](https://github.com/settings/apps):
   - Homepage: `http://localhost:3000`
   - Callback: `http://localhost:3000/api/auth/callback/github`
   - Webhook URL: `http://localhost:3000/api/github/webhook` (events: `push`, `deployment_status`; PR feedback arrives via the merge-push scan)
   - Permissions: Contents R/W, Pull requests R/W, Deployments R, Metadata R
   - Request user authorization (OAuth) during installation
2. In `.env.local`: `AUTH_SECRET`, `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (+ `GITHUB_APP_SLUG`, `GITHUB_WEBHOOK_SECRET`)
3. Restart dev server → **Sign in** → **Install the App** → **Connect** a repository

Repos are **shallow-cloned per job** into a temp directory and deleted when done.

**Continuous monitoring**

- `push` webhooks to the default branch trigger re-assessments (PR feedback arrives via the merge-push scan).
- **Tracked branch** (Settings): by default the repository's default branch is the project's truth. Set another branch (for example `develop`, when the Live site URL is a `develop` preview) and its pushes and deployments become authoritative, manual runs check it out, and the audited deployment can match the scanned commit.
- `deployment_status` (success, tracked branch) re-runs the assessment and ties it to the deployed commit. The runtime audit hits only the Live site URL from Settings, which must serve the tracked branch and load without sign-in; with no URL, the run is code only. The default branch needs a production deployment, another tracked branch a preview one. Only a run tied to the scanned commit can pass runtime-only requirements or replace source findings.
- Repo access uses short-lived App installation tokens — assessments keep working with no user signed in.

---

## How it works

1. **Assess** — Default preset is **Full RGAA 4** on connect (change in **Settings**).
   On **Requirements**, browse presets via **`?presetId=`** (shareable URLs).
   - Source scan: custom AST checks + `eslint-plugin-jsx-a11y`.
     Full check-id list: `CHECK_REGISTRY` in `packages/analysis-core/src/check-registry.ts`.
   - Re-assess skips unchanged files via snapshot diff when possible
     (runtime audits always re-scan all preview pages).
   - Optional **live site URL** (Settings → Runtime audit) enables Playwright + axe
     for contrast, landmarks, reflow, and other **runtime-only** rules
     (see `check-authority.ts`).
   - First runtime run: `npm run playwright:install`.
2. **Understand** — Each finding: what failed, why, where, impact, confidence, engine (`ast` or `runtime`).
3. **Remediate** — Source: verified patch → draft PR. Runtime: call-site guidance — fix in the app, not a generic `aria-label` on a shared component.
4. **Verify** — Merge PR + re-assess, or re-run page audit. Only `verified` closes the loop.
5. **Evidence** — Append-only log; export JSON, Markdown, or HTML report.
6. **Monitor** — Webhooks and re-assessments catch regressions.

**Also on findings:** copy patch/PR body, mark runtime work implemented outside
the platform, record human pass or exceptions on Requirements.

**AI** (optional, **off by default**): explanations, remediation suggestions,
constrained source patches. Organizations can bring their own key
(Vercel AI Gateway, OpenAI, Anthropic, Google Gemini or Mistral) under **Organization → AI**, or the operator can enable a platform
gateway fallback with `AI_GATEWAY_API_KEY` + `AI_MODEL` (no default model:
prompts can include client source code, so point it at a zero-data-retention
provider). Organization keys are AES-256-GCM encrypted with a dedicated
`AI_KEYS_ENCRYPTION_KEY`; spend limits live in the provider account. Patches must pass ComplyLoop before **Create
draft PR**. AI never sets requirement status.

---

## Commands

| Command                                                                | Purpose                                                                        |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `npm run dev`                                                          | Dev server; assessments in-process                                             |
| `npm run build` / `npm run start`                                      | Production build / serve                                                       |
| `npm run lint`                                                         | ESLint                                                                         |
| `npm run typecheck`                                                    | TypeScript strict                                                              |
| `npm run test`                                                         | Vitest                                                                         |
| `npm run test:db`                                                      | Postgres persistence integration (needs `DATABASE_URL`)                        |
| `npm run test:coverage`                                                | Coverage gate (`vitest.config.mts`)                                            |
| `npm run verify:gate`                                                  | Full gate, same steps as the CI quality job (see below)                        |
| `npm run db:migrate` / `db:reset -- --confirm <db name>` / `db:studio` | Apply migrations / wipe + remigrate / Drizzle Studio                           |
| `npm run db:ensure-owner`                                              | Backfill org owner                                                             |
| `npm run worker:drain`                                                 | Run queued assessment jobs locally (builds + runs the executor)                |
| `npm run ops:check`                                                    | Prod config sanity (DB + pending migrations + required env + queue depth)      |
| `npm run playwright:install`                                           | Chromium for runtime audits + e2e                                              |
| `npm run test:e2e`                                                     | Playwright e2e                                                                 |
| `npm run build:core` / `build:db`                                      | Compile workspace packages → `dist` (publish only; dev transpiles from source) |
| `npm run analyze`                                                      | Turbopack bundle report                                                        |

Definition of done: `npm run verify:gate`. It mirrors the CI quality job: `format:check`, `lint`, `typecheck`, `knip`,
`test:coverage`, `worker:build`, `build`. CI (`.github/workflows/ci.yml`) also runs a bundle analysis, the Postgres
integration tests (`db:migrate`, `drizzle-kit check`, `test:db`) and the Playwright e2e suite; those need live
infrastructure, so the local gate leaves them out.

---

## Repo layout

See [`AGENTS.md`](./AGENTS.md) (commands, graft) and [`docs/ai/architecture.md`](./docs/ai/architecture.md) (modules, persistence, flows).

---

## E2E tests

```bash
npm run playwright:install
createdb -h localhost -p 5433 -U complyloop complyloop_e2e   # once
npm run test:e2e
```

The run migrates and wipes its database first. It uses `complyloop_e2e`, never the dev one: the seed refuses any
database whose name does not end in `_e2e`.

Gated harness (`E2E_AUTH_ENABLED`) — **never** on customer deploys. See [`docs/vercel.md`](./docs/vercel.md).

---

## License

All rights reserved. The code is published for viewing only. See [LICENSE](./LICENSE).
