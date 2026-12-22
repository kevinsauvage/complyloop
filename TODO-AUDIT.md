# TODO — whole-repo audit (2026-12-21)

**Every item is done (2026-12-22).** Delete this file once the changes are pushed.

Findings from a full audit of `src/`, `packages/`, `scripts/`, `.github/` and the config. Each item has a
concrete failure case. Tick an item and delete it once it ships; the fix lives in `git log`.

**What this repo does:** ComplyLoop connects a GitHub repository, scans its React/TypeScript source (AST) and its live
site (Playwright + axe) against RGAA/WCAG, and keeps requirements, findings, remediations and an append-only evidence
trail in Postgres. Scans run as pg-boss jobs drained by a GitHub Actions worker; the web app runs on Vercel.

**Load assumed:** one operator, a handful of orgs and repos, a few pushes per hour per repo, and up to two scans running
at once on one Actions runner. No item below depends on high traffic.

**Line references** were remapped after the E4 comment cleanup (2026-12-21).

**State after the work (2026-12-22):** the full gate passes, with 2532 unit tests, 60 Postgres tests and all 44 e2e
specs; `npm audit` reports 0 advisories. Three independent reviews of the changes were done and their findings fixed.

**Legend:** **Must** = wrong results, security hole or data loss. **Should** = real bug at a smaller scale, risky
code, real slowness or code that should not exist. **Nice** = small win. **Ask first** = touches `drizzle/`, `src/core/`
or `packages/analysis-core/src/contract/` (AGENTS.md boundary).

**Summary:** 7 Must, 24 Should, 4 Nice (C5–C7 added by the 2026-12-21 review of the cleanup). Start with A1 (false "passed" from coverage matching), A2 (findings closed on
pages that were not audited) and A5 (AI reviews cannot run in the production worker).

---

## Must fix — trust of results

### [x] A1. A page that was never rendered counts as "covered", so its source findings are dropped

- **Done (2026-12-22):** coverage follows Next's routing rules (groups, private folders, intercepting pages, specificity); one winning route per scanned URL.
- **Where:** `src/server/assessment/runtime-coverage.ts` (`routeFromSegments`, `routeMatches`,
  `buildRuntimeCoverage`), consumed by `filterAstFindingsForAuthority` in
  `packages/analysis-core/src/merge-findings.ts`
- **Failure case:** A Next.js app has `app/products/new/page.tsx` and `app/products/[id]/page.tsx`. The runtime audit
  renders `/products/new`. `routeMatches` says both files match it, because a dynamic segment matches any value. Next.js
  renders only the static page there, but `[id]/page.tsx` is added to `coveredFiles`. `filterAstFindingsForAuthority`
  then drops that file's AST findings for runtime-owned and composition-sensitive checks, and the requirement can end
  up `passed` with nothing having looked at that page. The same happens in two other cases:
  1. A required catch-all (`[...slug]`) matches `/docs`, which needs zero segments, so only `[[...slug]]` should.
  2. A private folder (`app/_drafts/page.tsx`) is never routable, but `_drafts` is dropped like a route group, so the
     file maps to `/`.
- **Why it matters:** CLAUDE.md: "no unchecked passed". This is a false pass path.
- **Fix:**
  1. Resolve each scanned route to the **one** page file Next.js would render. Static segments beat dynamic ones,
     dynamic ones beat catch-alls, a required catch-all needs at least one segment, and an optional catch-all may have
     zero. Add only that file to `coveredFiles`.
  2. Treat a `_`-prefixed folder as not routable: return `null` from `appPageRoute`.
- **Test:** `runtime-coverage.test.ts` cases: `/products/new` covers `new/page.tsx` only; `/docs` does not cover
  `docs/[...slug]`; `app/_drafts/page.tsx` has no route.

### [x] A2. A runtime finding on a page that was not audited this run is marked "resolved"

- **Done (2026-12-22):** a runtime finding resolves only when its page (or the link crawl) was checked this run; a page removed from the routes closes with reason `route_out_of_scope`.
- **Where:** `src/server/assessment/assessment-findings.ts:220-248` (`shouldResolveOpenFinding`)
- **Failure case:** The project audits `/` and `/contact`, and there is an open finding on `/contact`. The admin removes
  `/contact` from the runtime routes, or sitemap discovery returns more pages than `maxRuntimePages()` and `/contact`
  falls past the cap. The next scan renders only `/`. For the `/contact` finding, the route is neither failed nor
  scanned, so the function reaches `if (input.runtimeRan) return true;` and the finding is closed, with a `resolved`
  evidence row, even though nothing re-checked that page. If the page comes back in a later run, the finding reopens
  and raises a regression alert. No test covers this case.
- **Why it matters:** Append-only evidence claims a fix that never happened.
- **Fix:**
  1. For a runtime-owned finding with a known route, resolve only when `runtimeScannedRoutes` contains that route.
     Keep `runtimeRan` as the rule only for findings with no route (site-level).
  2. When a route left the configured scope on purpose, record it as out of scope (a distinct evidence event), not as
     resolved.
- **Test:** add a `shouldResolveOpenFinding` case: runtime ran, the finding's route is not in `runtimeScannedRoutes`,
  so the result is `false`.

### [x] A3. A retried old commit can overwrite the state of a newer commit

- **Done (2026-12-22):** compares a `requestedAt` stamp refreshed on every fold, not `created_on`: a retrying job can absorb a newer push. Jobs without a ref read the branch head, so they are never stale.
- **Where:** `src/server/assessment/assessment-pipeline.ts:38-124` (`applyAuthoritativeAssessment`),
  `src/server/assessment/assessment-jobs.ts:128-185` (coalescing only touches queued jobs)
- **Failure case:** Job A (push `sha1`) is running. A push of `sha2` creates job B, which waits because the project
  group allows one active job. A fails on a transient error. pg-boss sets it to `retry` with a 30 s delay, so B is
  claimed first and applies `sha2`. Then A retries and applies `sha1`. Nothing in the apply step compares commit age.
  The project now shows `sha1` as its current state, findings fixed in `sha2` come back, and `buildRegressionAlerts`
  raises false regression alerts. (The compare step sees `sha2...sha1` as "behind" and does a full scan, so the scan of
  `sha1` itself is right; it is the wrong commit to apply.)
- **Why it matters:** False regression alerts, and a dashboard that moves backwards in time.
- **Fix:**
  1. Inside the apply transaction, after the status check at `:75`, look up whether a webhook or manual job for this
     project that was **created after** this job has already completed (`pgboss.job`, `state = 'completed'`,
     `created_on > this.created_on`, same `data->>'projectId'`). Add the query to
     `packages/db/src/repo/assessment-jobs.ts`.
  2. If one exists, skip the apply, complete the job, and write one `assessment_job` evidence row with
     `phase: "superseded"` and the newer job id.
- **Test:** a pipeline test with two jobs where the newer one completes first; the older apply writes no findings or
  alerts and records `superseded`.

## Must fix — pipeline and security

### [x] A4. A failed webhook delivery loses the push for good

- **Done (2026-12-22):** projects are isolated and a partial failure still drains and answers 503. An hourly private Vercel Schedule (`/api/schedules/catch-up`) queues a branch head no job and no assessment ever saw.
- **Where:** `src/app/api/github/webhook/route.ts:94-113`, `src/server/github/webhook.ts:259`, `:356-367`
- **Failure case:** Postgres blips for two seconds during a push. `enqueueAssessmentJob` throws, and the route
  returns 503. GitHub does **not** redeliver failed deliveries
  on its own; it only redelivers when someone clicks redeliver or calls the API. No job is queued. The 15-minute cron
  only drains jobs that already exist (its gate skips the whole run when the queue is empty), so the push is never
  assessed until the next push. The same thing happens when one repo is connected in several orgs and
  `assertRateLimit("webhook:<project>")` throws for one of them: the loop stops, the whole delivery returns 503, and
  the remaining projects get nothing.
- **Why it matters:** The product promises continuous re-assessment. A skipped commit leaves the dashboard showing the
  previous commit as current, with no signal that anything was missed.
- **Fix:**
  1. Isolate per-project work in `handleGitHubWebhookEvent`: wrap each `handleProjectDelivery` in `try/catch`, collect
     the errors, and throw after the loop so the projects that succeeded keep their jobs.
  2. Add a catch-up sweep that does not depend on queue depth: a Vercel Schedule (the app already holds the App
     credentials) that, for each GitHub project, reads the tracked branch head (`repos.getBranch` with the installation
     token), compares it with the newest assessed `sources.gitHead` and the newest queued ref, and enqueues the **head**
     when both differ, then dispatches the drain. Enqueuing the head (not replaying old deliveries) cannot apply a stale
     commit and works with A3. Rate-limited projects are simply picked up on the next sweep.
  3. Done: the route comments (E4) and the 503 body (E2) no longer claim GitHub retries.
- **Test:** a webhook unit test where the second of two routed projects throws still returns `jobIds` for the first;
  a sweep unit test (mocked Octokit) that enqueues when head ≠ last assessed head and does nothing when equal.

### [x] A5. AI requirement reviews cannot run in the production worker

- **Done (2026-12-22):** the worker gets `AI_KEYS_ENCRYPTION_KEY` (reviews never use the operator key, so nothing else is passed) and warns when it is missing; the message points to the operator.
- **Where:** `.github/workflows/assessment-worker.yml:403-419`, `src/server/ai/ai-config.ts:74-79`,
  `src/server/ai/secret-box.ts`, `src/server/assessment/requirement-review-worker.ts:27`
- **Failure case:** `review_requirement` jobs run in the Actions worker and call `prepareOrgOwnAiCall`, which must
  decrypt the org's key with `AI_KEYS_ENCRYPTION_KEY`. The drain step passes only `DATABASE_URL`, `GITHUB_APP_ID` and
  `GITHUB_APP_PRIVATE_KEY`. `openSecret` throws `not_configured`, `orgAiConfig` turns that into "Your organization's AI
  key can't be read. An admin must re-enter it". Every review fails, and the message sends admins to re-enter a key
  that is fine.
- **Why it matters:** A shipped feature that cannot work in production, with a misleading fix-it message.
- **Fix:**
  1. Add `AI_KEYS_ENCRYPTION_KEY: ${{ secrets.AI_KEYS_ENCRYPTION_KEY }}` to the drain step, plus `AI_GATEWAY_API_KEY`
     and `AI_MODEL` if any worker path uses the operator fallback.
  2. Add the three names to the worker's required-env check in `scripts/assessment-worker-drain.ts` (warn, do not
     exit, when AI is optional) and to the secrets list in the workflow header and `docs/vercel.md`.
  3. In `orgAiConfig`, map `reason === "not_configured"` to an operator-facing message, not "re-enter the key".
- **Test:** `ai-config.test.ts`: a missing encryption key yields the operator message, not `ai_key_unreadable`.

### [x] A6. The assessment worker runs as a non-production process

- **Done (2026-12-22):** production env, Sentry init and flush on the drain step; `sslmode` is required for every remote host; SQL logging only with `DB_DEBUG=1`.
- **Where:** `.github/workflows/assessment-worker.yml:403-419`, `packages/db/src/postgres.ts:63-81`,
  `scripts/assessment-worker-drain.ts`, `src/server/observability.ts:63-79`
- **Failure case:** The drain step sets no `NODE_ENV`, and the esbuild bundle does not define it. So:
  1. `createPostgresClient` skips the "`sslmode` required" check (`:67-78`). If the `DATABASE_URL` repository secret
     lacks `sslmode=require`, the worker talks to the production database in plaintext from a shared Actions runner.
  2. `debug` defaults to on (`:83`), so every SQL statement of every scan is written to the Actions log.
  3. Nothing calls `Sentry.init` in the worker and `SENTRY_DSN` is not passed, so every `reportError` from scans,
     checkouts and applies (the most failure-prone code) is a no-op. Failures show up only in Actions logs.
- **Why it matters:** The scan pipeline is the product. Its errors are invisible to monitoring, and a config slip
  silently downgrades database transport security.
- **Fix:**
  1. Add `NODE_ENV: production` and `SENTRY_DSN: ${{ secrets.SENTRY_DSN }}` to the env of the **drain step only**
     (setting it for the job would make `npm ci` skip devDependencies).
  2. Call `Sentry.init(sentryInitOptions(process.env.SENTRY_DSN))` at the top of `main()` in the drain script, and
     `await Sentry.flush(2000)` in `shutdown` and `crash`.
  3. In `createPostgresClient`, base the TLS rule on the host, not on `NODE_ENV`: require `sslmode` for every
     non-local host unless `DATABASE_SSL_INSECURE` is set.
  4. Turn SQL debug logging on only with an explicit `DB_DEBUG=1`.
- **Test:** extend `packages/db/src/postgres.test.ts`: a non-local URL without `sslmode` throws with `NODE_ENV`
  unset; debug is off unless `DB_DEBUG=1`.

### [x] A7. The SSRF guard does not see main-document redirects, DNS rebinding or WebSockets

- **Done (2026-12-22):** an in-process proxy (`runtime/guard-proxy.ts`) resolves, checks and connects in one step for Chromium and the link crawl; sitemap discovery uses `pinnedFetch`. Tested in real Chromium with redirects and WebSockets to private hosts, and with a host that turns private.
- **Where:** `packages/analysis-core/src/runtime/navigation-guard.ts:30-67`,
  `packages/analysis-core/src/runtime/url-safety.ts:149-160`,
  `src/server/assessment/runtime-routes-discovery.ts:96-172`, `packages/analysis-core/src/runtime/scan.ts:144-184`
- **Failure case:** Any org admin can set the live site URL.
  1. **Redirects (verified):** the guard calls `route.continue()` for the main document, and Chromium follows a 302
     without calling the route handler again. A local experiment with `/a` → 302 → another host showed the handler saw
     only `/a` while the page ended on the second host. So `https://attacker.example/` → 302 →
     `http://169.254.169.254/…` or `http://127.0.0.1:<port>/` is fetched by the runner's Chromium.
     `assertPageAllowed` runs after the load, when the request has already been sent, and the redirect-hop counter only
     ever sees the first hop.
  2. **DNS rebinding:** `assertSafeRuntimeUrl` checks one DNS answer, then `fetch` (sitemap discovery, inside the
     Vercel function), `route.fetch` and Chromium resolve again. `assertStableRuntimeDns` resolves twice in a row,
     which a counting DNS server passes easily.
  3. **WebSockets:** `context.route("**/*")` never sees them, so audited page script can open `ws://127.0.0.1:<port>`.
     (linkinator is fine: its redirect targets go through `linksToSkip`, which re-checks them.)
- **Why it matters:** The app makes requests chosen by tenants from inside its own infrastructure.
- **Fix:**
  1. Main document: in the route handler, use `route.fetch({ maxRedirects: 0 })`. On a 3xx, store the `Location`,
     `route.abort()`, and let `runtime-navigation.ts` validate it with `assertSafeRuntimeUrl`, count the hop, and
     `page.goto` it. On a 2xx, `route.fulfill({ response })`.
  2. Node fetches (discovery): send requests through `node:https`/`node:http` with a `lookup` option that returns the
     vetted record from `resolveSafeRuntimeUrl` (no new dependency; respects the "never add `ssrf-guard/node`" rule).
  3. Chromium: pin the audited host with `--host-resolver-rules=MAP <host> <vetted-ip>` when launching the scan
     browser.
  4. Add `context.routeWebSocket(/.*/, …)` that checks the URL with `allowRuntimeNavigation` and closes it when blocked.
- **Test:** a Playwright test with a local server that redirects to a blocked host: the second request never reaches
  the server; a `url-safety` test with a lookup that changes answer on the third call; a `routeWebSocket` test that
  blocks `ws://127.0.0.1`.

---

## Should fix — security

### [x] B1. A removed member can come back (org writes lock per user, not per org)

- **Done (2026-12-22):** membership writes of one org share `orgMembersLockKey(orgId)`, invite claims included; a role change is a plain `UPDATE`.
- **Where:** `src/server/workspace/workspace-write.ts:125-175`, `packages/db/src/repo/orgs.ts:100-150`
- **Failure case:** Admin 1 changes member M's role while admin 2 removes M. Each action takes
  `orgWriteLockKey(<own userId>)`, so they do not wait for each other. Admin 2's delete commits. Admin 1's transaction
  already loaded M, and `upsertMembershipById` is `INSERT … ON CONFLICT (id) DO UPDATE`, so it inserts M again with the
  new role. M keeps access the other admin just revoked. A removal and an invite, or a removal and a "leave", race the
  same way.
- **Why it matters:** Revoking access must stick. This is a tenancy boundary.
- **Fix:**
  1. Give `withOrgWrite` the target `orgId` and take an org lock (`orgMembershipLockKey(orgId)` in
     `packages/db/src/postgres.ts`) **before** `loadTenancyDb` reads the memberships. Use it for invite, remove, leave,
     change role and delete.
  2. Make role changes a plain `UPDATE … WHERE id = $1` that throws `PublicError("Member no longer exists.")` when no
     row changed, instead of an upsert.
- **Test:** add a case to `packages/db/src/repo/orgs-concurrency.test.ts` that runs a role change and a removal
  concurrently and asserts the member stays removed.

### [x] B2. GitHub tokens are not redacted, and job errors go into append-only evidence unredacted

- **Done (2026-12-22):** every GitHub token prefix is redacted; job errors are redacted before they are cut to 500 characters, in pg-boss and in evidence.
- **Where:** `src/lib/redact.ts:2-15`, `src/server/assessment/assessment-pipeline.ts:180-205`,
  `src/server/assessment/assessment-job-lease.ts:88-101`
- **Failure case:** An Octokit or isomorphic-git error message contains an installation token (`ghs_…`), an OAuth
  token (`gho_…`/`ghu_…`) or a PAT (`ghp_…`, `github_pat_…`). No pattern in `REDACTIONS` matches a bare GitHub token.
  `recordAssessmentFailureEvidence` stores `error.message` as-is in `evidence.detail.error`, which is insert-only (it
  can never be cleaned) and is returned in full by the evidence JSON export (`/projects/<id>/evidence/export` selects
  whole rows). `failAssessmentJob` stores the same text in pg-boss `output`.
- **Why it matters:** A leaked installation token can write to the customer's repository, and the evidence table is
  designed never to change.
- **Fix:**
  1. Add `[/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "***"]` to `REDACTIONS`.
  2. Run `redactSecrets` on the message in `recordAssessmentFailureEvidence` and in `failAssessmentJob` before it is
     stored, and cap it at 500 chars as the poll view already does.
- **Test:** `redact` unit test for each GitHub token prefix; a pipeline test that a failure message containing a
  `ghs_` token is stored redacted.

### [x] B3. Stored GitHub tokens are encrypted with a key reused from `AUTH_SECRET`

- **Done (2026-12-22):** HKDF key with its own label and the user id as AAD. Tokens stored before this read as "sign in again".
- **Where:** `src/server/github/github-tokens.ts:30-50`
- **Failure case:** The AES key is `sha256(AUTH_SECRET)`, the same secret that signs session JWTs, with no purpose label
  and no associated data. Rotating `AUTH_SECRET` (the normal response to a leak) makes every stored OAuth and refresh
  token undecryptable at once. A ciphertext copied from one user's row to another decrypts fine, because nothing binds
  it to the user. The key also reads `process.env.AUTH_SECRET` directly, bypassing `resolveAuthSecret()`.
- **Why it matters:** These are user GitHub credentials. Key reuse across purposes and no binding to the owner are
  both avoidable weaknesses.
- **Fix:**
  1. Derive the key with HKDF: `hkdfSync("sha256", secret, "", "complyloop:github-tokens:v1", 32)`, or reuse the
     `secret-box` pattern with a dedicated `TOKEN_ENCRYPTION_KEY`.
  2. Pass `userId` as AAD to `sealAead`/`openAead`, as `secret-box` already does with `orgId`.
  3. Sign in again locally to re-seal (no migration needed at this stage).
- **Test:** `github-tokens.test.ts`: a token sealed for user A fails to open for user B.

### [x] B4. Login redirect breaks on callback URLs with a query string (Ask first: `src/core/`)

- **Done (2026-12-22):** `safeCallbackUrl` checks the parsed URL; the proxy keeps the query.
- **Where:** `src/proxy.ts:170-177`, `src/core/callback-url.ts:7-17`
- **Failure case:** A signed-in user opens `/login?callbackUrl=/projects/p1/findings?status=open` (a second tab, or a
  stale bookmark). The proxy assigns the whole value to `URL.pathname`, which encodes `?` as `%3F`, and redirects to
  `/projects/p1/findings%3Fstatus=open`, a 404. Separately, `safeCallbackUrl` only checks prefixes: `"/\t/evil.com"`
  and `"/.//evil.com"` both pass, and both turn into `//evil.com` once a URL parser cleans them. Today this is safe only
  because both callers keep the origin; the obvious refactor (`new URL(value, req.url)`) would be an open redirect
  (checked: `new URL("/.//evil.com", "http://x").pathname` is `//evil.com`, and resolving that against the app origin
  gives `http://evil.com/`).
- **Why it matters:** A broken redirect after login, and a validator that is one refactor away from an open redirect.
- **Fix:**
  1. Make `safeCallbackUrl` parse, then check the **result**: build `new URL(value, "http://x")`; return `"/projects"`
     unless the origin is `http://x` **and** the parsed `pathname` starts with a single `/` (not `//`); otherwise return
     `pathname + search`.
  2. In the proxy, set `pathname` and `search` separately on the cloned `nextUrl` (which keeps the origin), instead of
     writing a path with a query into `pathname`.
- **Test:** `callback-url.test.ts` cases for `"/\t/evil.com"`, `"/.//evil.com"`, `"/%2F/evil.com"` and a path with a
  query; a `proxy.test.ts` case that keeps the query.

### [x] B5. Alert actions skip the re-authorization that every other project write does

- **Done (2026-12-22):** alert actions use `withProjectTx`; the unauthorized lock is now `withProjectLockForWorker`.
- **Where:** `src/server/actions/alerts.ts:27-70`, `src/server/workspace/db.ts:19-28`
- **Failure case:** `markAlertReadAction` checks permission, then takes the lock through `withProjectLock`, which does
  not check again. A member removed while waiting for the lock still marks the alert. `withProjectTx` exists to close
  exactly this gap, and AGENTS.md asks actions to use it.
- **Why it matters:** Two write primitives with different guarantees; the weaker one leaks into user actions.
- **Fix:**
  1. Rewrite both alert actions with `runProjectAction(() => projectIdForAlert(alertId), "project.remediate", …)`.
  2. Keep `withProjectLock` for workers only (no session), and say so in its name (`withProjectLockForWorker`).
- **Test:** update `alerts.test.ts` to assert the second authorization runs.

---

## Should fix — correctness and operations

### [x] C1. A failed scan waits up to 15 minutes before its retry runs

- **Done (2026-12-22):** the drain waits for the next backed-off retry within its budget.
- **Where:** `packages/db/src/job-queue.ts:13-20`, `src/server/assessment/assessment-scheduler.ts:101-114`,
  `scripts/assessment-worker-drain.ts:46-60`
- **Failure case:** A scan fails once. pg-boss schedules the retry 30 s later. The next claim in the same drain finds
  nothing ready, returns `idle`, and the drain exits. No dispatch is sent for a retry, so it waits for the `*/15` cron,
  which GitHub often runs late.
- **Why it matters:** Users see "will retry automatically" and then nothing happens for a quarter of an hour.
- **Fix:**
  1. In the drain loop, when a batch returned any `retrying` result and the deadline allows, sleep until the retry is
     due (`retryDelay * 2^(attempt-1)` seconds, capped at the remaining budget) and loop again.
  2. Keep the cron as the backstop.
- **Test:** a scheduler test with a fake clock where a `retrying` result causes one more claim after the delay.

### [x] C2. Cancel does not stop the scan, and can still write "failed" evidence

- **Done (2026-12-22):** the heartbeat (now 20 s) aborts checkout, scan and link crawl; a job that already left the worker records no failure.
- **Where:** `src/server/assessment/assessment-worker.ts:62-164`, `:295-313`,
  `src/server/assessment/assessment-job-lease.ts:88-101`
- **Failure case:** A user cancels a 15-minute scan. The heartbeat notices only after up to 5 minutes
  (`ASSESSMENT_JOB_HEARTBEAT_MS`), and even then `cancelledRemotely` only skips the apply; checkout, AST and the full
  Playwright pass keep running and use runner minutes. If the scan then throws (a timeout, say), the `catch` calls
  `failAssessmentJob` (which ignores `affected === 0`) and `recordAssessmentFailureEvidence` writes "failed attempt N;
  retrying" to append-only evidence for a job the user cancelled.
- **Why it matters:** Wasted runner time, and an evidence record that contradicts what happened.
- **Fix:**
  1. Pass an `AbortSignal` from the worker into `scanAssessment` and the runtime scan; abort it when the heartbeat sees
     the job leave `active`. Check `signal.aborted` between pages and between stages.
  2. Make `failAssessmentJob` return `"cancelled"` when `affected === 0`, and skip failure evidence in that case.
- **Test:** worker test: cancel during scan, scan throws, no failure evidence is written and the result kind is
  `cancelled`.

### [x] C3. The drain script does not release jobs on SIGTERM or on a normal error

- **Done (2026-12-22):** the step runs Node directly; SIGTERM, SIGINT and a crashed batch hand claimed jobs back.
- **Where:** `scripts/assessment-worker-drain.ts:120-150`, `.github/workflows/assessment-worker.yml:412`
- **Failure case:** The Actions step hits its timeout or someone cancels the run. There is no signal handler, so claimed
  jobs stay `active` until pg-boss's 15-minute heartbeat expires. The step also runs `npm run worker:drain`, which
  starts `sh` → `node`; the signal may stop at `npm`/`sh` and never reach the worker. And when `main()` rejects (for
  example `failAssessmentJob` throws because the DB dropped), `shutdown(1)` exits while the second concurrent worker is
  mid-scan, without calling `releaseInFlightAssessmentJobs`.
- **Why it matters:** Jobs look "running" for 15 minutes after the worker is gone, and the next drain skips them.
- **Fix:**
  1. Split the step: `npm run worker:build`, then `exec node dist/worker/assessment-worker-drain.cjs`, so the signal
     reaches Node.
  2. Register `SIGTERM` and `SIGINT` handlers that call `crash(new Error("Worker terminated"))`, and cut the release
     race in `crash` to about 5 s (Actions sends SIGKILL a few seconds after the first signal; check the current
     runner docs for the exact grace period).
  3. In the `main().then(…, onError)` branch, call `releaseInFlightAssessmentJobs` before `shutdown(1)`.
- **Test:** a drain-script unit test that a rejected `main` calls the release with the in-flight ids.

### [x] C4. The database pool is pinned to one IP for the life of the process

- **Done (2026-12-22):** connects by host name; the public-DNS address is only used when the OS lookup fails.
- **Where:** `packages/db/src/postgres.ts:48-55`, `:166-180`
- **Failure case:** `createPostgresClient` resolves the host once and connects by IP. When the provider fails over or
  rotates the address (Neon and Aiven both do), every warm Vercel instance (Fluid Compute keeps them alive) and the
  worker keep reconnecting to the old IP until the process dies.
- **Why it matters:** An outage that outlasts the database's own recovery.
- **Fix:** pass the hostname to `postgres()` normally. Only fall back to the public-DNS IP when `dns.lookup` fails (the
  case the code was written for), and keep `servername` for TLS. Better: drop the public-DNS fallback, since it only
  worked around a provisioning delay.
- **Test:** `postgres.test.ts`: when the OS lookup succeeds, the `host` passed to the client is the hostname.

---

### [x] C5. A redelivered webhook can roll a queued job back to an older commit

- **Where:** `enqueueAssessmentJob` in `src/server/assessment/assessment-jobs.ts` (keyed lookup, then coalescing)
- **Failure case:** Push A (delivery D1) creates job J1, keyed by D1. Pushes B (D2) and C (D3) coalesce into J1, so
  J1.ref = C; D2 and D3 never get keyed rows. Someone redelivers D2 while J1 is queued: the keyed lookup misses, the
  coalesce branch sets J1.ref back to B, and C goes into `supersededRefs` without ever being assessed. Redelivering D2
  after J1 finished creates a new job for the outdated commit B. This was already true before E2: the old route
  handled duplicate deliveries in full.
- **Fix:** never let coalescing replace a queued ref with an older one (compare against the newest push recorded for
  the project, as `latestWebhookJobRef` does for deployments), and skip a webhook enqueue whose ref is already in the
  queued job's `ref` or `supersededRefs`.
- **Test:** enqueue A, B, C with three keys, then re-enqueue B's key: the queued ref stays C.
- **Done:** a coalesced job records the delivery keys it absorbs (`absorbedKeys` in the job data), and enqueue looks
  them up before coalescing, so a redelivery returns its job while queued or after it ran. Ordering by ref was not
  used: a force-push back to an older commit is a legitimate new head. Test in `assessment-jobs.concurrency.test.ts`.

### [x] C6. Replayed deliveries rewrite project metadata from a stale payload

- **Where:** `handleGitHubWebhookEvent` (repository identity self-heal) and `handleProjectDelivery`
  (`persistDefaultBranchIfChanged`, `recordProjectLastDeployment`) in `src/server/github/webhook.ts`
- **Failure case:** The repo is renamed `acme/old` → `acme/new`. Redelivering a pre-rename push sets the project's
  `fullName` back to `acme/old` (and the default branch likewise), and API calls and clones use the stale name until
  the next live delivery. Replays also spend the `webhook:<project>` rate limit (60/min).
- **Fix:** only apply identity/default-branch/deployment writes when the delivery is not older than what is stored
  (compare the payload's head commit or deployment timestamp), or take these values from the GitHub API instead of
  the payload.
- **Test:** a webhook unit test replaying an older push leaves `fullName` and `defaultBranch` unchanged.
- **Done:** when a payload's name or default branch differs from the stored one, the handler reads the repository by
  id with the installation token and writes what GitHub reports; if that call fails it writes nothing and still
  queues the scan. Without an installation (dev, e2e) it keeps using the payload. `lastDeployment` was already safe:
  a deployment of any commit other than the newest push is ignored. The rate limit still counts replays, as intended.

### [x] C7. "Run now" treats a scan running over 60 minutes as dead

- **Not a bug:** pg-boss itself fails an active job once `started_on + expire_seconds` passes, heartbeat or not
  (`plans.js`), and `leaseExpiresAt` is already the earlier of that and last heartbeat + `heartbeatSeconds`. Only the
  comment above `hasLiveLease` was wrong; it now says this.

## Should fix — performance

### [x] D1. Every page view opens a transaction and takes an advisory lock

- **Where:** `packages/db/src/workspace-load.ts:93-101`, `packages/db/src/repo/orgs.ts:278-288`
- **Failure case:** `getWorkspace()` → `loadTenancyDb` → `provisionPersonalOrg` runs on each request of a signed-in
  user, and `provisionPersonalOrg` always opens a transaction and takes `pg_advisory_xact_lock` before its cheap
  "already provisioned?" check. With a pool of 3, two dashboards and a server action already contend for connections.
- **Why it matters:** A write-path round trip on every read, on a deliberately tiny pool.
- **Fix:** run `isPersonalOrgProvisioned` on the plain connection first and return early; only take the transaction and
  lock when it is false (re-check under the lock as today).
- **Test:** `workspace.test.ts`: a provisioned user's load issues no `pg_advisory_xact_lock`.
- **Done:** `provisionPersonalOrg` answers "already provisioned" on the plain connection and takes the lock only for a
  new user, re-checking under it. Test in `orgs-concurrency.test.ts`: a provisioned user does not wait on a held lock.

### [x] D2. Repository checkouts download twice, and connect clones a whole repo in a web request

- **Where:** `src/server/assessment/repo-checkout.ts:147-189`, `:52-91`, `src/server/actions/connect.ts:92-96`,
  `src/server/workspace/connect-github.ts:100-107`
- **Failure case:**
  1. Every webhook job has a `ref`, and `withRepoCheckout` first clones the default branch, then fetches the ref and
     checks it out: two network downloads per scan.
  2. `connectGitHubRepoAction` clones the full repo (up to 120 s, no quota check) inside the Vercel function only to
     ask "are there `.ts/.tsx/.js/.jsx` files?". It does this **before** checking that the user may connect projects
     in the active org, so a viewer can make the server clone (10 per minute).
  3. `Promise.race` with the timeout does not stop `git.clone`; it keeps downloading and writing after `rmSync`.
- **Why it matters:** Slow scans and slow connects, and `/tmp` pressure on Vercel.
- **Fix:**
  1. For a SHA ref: `git.init` + `git.fetch({ ref: sha, depth: 1, singleBranch: true })` + `git.checkout`, no default
     clone. For a branch ref: `git.clone({ ref, singleBranch: true, depth: 1 })`.
  2. In connect, check the org permission first, then replace the clone with
     `GET /repos/{owner}/{repo}/git/trees/{default_branch}?recursive=1` and test the paths with the source-file filter.
     When the response has `truncated: true`, the repo is large: accept it if any listed path matches, and otherwise
     fall back to the clone.
  3. Make the timeout real: wrap the isomorphic-git `http` plugin so each request and its body iterator throw once a
     deadline passes (isomorphic-git takes no `AbortSignal`). Verify with a test that the clone promise rejects and no
     file is written after the deadline.
- **Test:** `repo-checkout.test.ts`: a SHA checkout performs one fetch and no clone of the default branch;
  `connect.test.ts`: a viewer is refused before any GitHub call.
- **Done:**
  - Checkout:
    - A full SHA is fetched alone (`init` + `fetch` + `checkout`) and a branch is cloned alone, so the default branch
      is never downloaded first.
    - At the deadline the HTTP client's `AbortSignal` stops the sockets. A race on the same signal makes the checkout
      reject even when isomorphic-git's stream adapter drops the socket error.
  - Connect:
    - The permission is checked before any GitHub call.
    - The user's own access is checked before the App is asked for the installation, so the error never reveals a
      private repository the user cannot see.
    - The default branch's tree is read from the API, with a clone only when a truncated tree lists no source.
  - Independent review: a timed-out clone that recreates its directory is cleaned up when it settles, and only a missing
    commit is reported as "ref not found".
  - Run against real GitHub with a copy of the transfer logic, not `withRepoCheckout` itself:
    - a SHA fetch takes 2 requests;
    - an unknown SHA fails at checkout, which is mapped to `ref_not_found`;
    - an abort after 2 MB of packfile rejects within milliseconds.
  - The connect permission order and the tree API were tested only with mocks (`connect.test.ts`,
    `connect-github.test.ts`). The deadline covers the whole transfer, including checkout.

### [x] D3. The repo picker refetches every repository on each keystroke, and "Load more" is wrong

- **Where:** `src/server/github/github-app.ts:178-238`, `:86-98`
- **Failure case:** The cache key includes `q`, so typing `a`, `ab`, `abc` lists every repo of every installation three
  times (`octokit.paginate` follows all pages). `paginate` also starts at `page` and reads to the end, then the code
  filters and slices; so page 2 of a search is "matches among installation repos 51 onward", which repeats or skips
  results from page 1. The UI does request page 2 (`use-github-repo-search.ts:20`). `installationHasRepo` lists every
  repo of an installation to check one name.
- **Why it matters:** Slow typeahead for accounts with many repos, GitHub rate-limit burn, and "Load more" shows
  duplicates.
- **Fix:**
  1. Cache the **unfiltered** full list per token hash for the TTL; filter and slice in memory with
     `offset = (page - 1) * perPage`.
  2. Replace `installationHasRepo` with one App-JWT call, `GET /repos/{owner}/{repo}/installation`, and keep the check
     that the returned id is in the **user's** installation list. The connect action also checks the user's own access
     with `fetchRepo` (`canPush`), so no user check is lost.
- **Test:** `github-app.test.ts`: two queries in a row make one listing call; page 2 of a filtered search starts where
  page 1 ended.
- **Done:** the full repository list is cached per token for 30 s, including while the request is in flight, and is dropped
  if the request fails. Each query filters and pages it in memory with an offset. Connect resolves the installation with one App call
  (`GET /repos/{owner}/{repo}/installation`) and still requires it to be one of the user's. Tests in
  `github-app.test.ts`, with GitHub mocked.

### [x] D4. The requirements page re-renders on the server every 5 s, forever

- **Where:** `src/app/(app)/projects/[projectId]/requirements/_components/review-queued-refresh.tsx:8-15`
- **Failure case:** While an AI review is queued, `router.refresh()` re-runs the whole requirements page every 5 s,
  even in a hidden tab, with no stop. If the review job dies (see A5), the tab polls until it is closed.
- **Why it matters:** Each refresh is a full server render with several DB queries.
- **Fix:** skip while `document.hidden`, stop after a ceiling (for example 10 minutes), and back off (5 s → 30 s). The
  pattern already exists in `assessment-job-status-live.tsx`.
- **Test:** component test with fake timers: no refresh while hidden, none after the ceiling.
- **Done:** the first refresh comes after 5 s, then the interval backs off to 30 s. It skips hidden tabs, is shared by every queued review on the
  page, and stops after 10 minutes with a "reload" message. Tests in `review-queued-refresh.test.tsx`.

### [x] D5. The rate limiter writes to the database on every job poll

- **Where:** `src/server/rate-limit.ts:26-38`, called from both `src/app/api/projects/[projectId]/assessment-jobs`
  routes
- **Failure case:** Each poll (every 3 s per visible tab) runs a transaction, an advisory lock and an upsert just to
  count. Three visible run pages make exactly the 60 polls a minute the limit allows.
- **Why it matters:** The hottest read path pays a write, on a pool of 3.
- **Fix:** drop the limiter on the two read-only poll endpoints (they are cheap, authenticated and scoped to one
  project) or move it to an in-memory per-instance counter; keep the Postgres limiter for expensive actions.
- **Test:** route tests updated; no `rate_limit_buckets` write on a poll.
- **Done:** the job-poll limiter is removed from both routes; they stay session- and project-authorized.

### [x] D6. Closing human-review findings writes evidence one row at a time

- **Where:** `src/server/assessment/human-review-findings.ts:37-48`
- **Failure case:** Accepting a pass for a control with many open human-review findings runs one `INSERT` per finding
  inside the project lock. `insertEvidenceRecords` already does a batch insert.
- **Fix:** build the records and call `insertEvidenceRecords(tx, records)` once.
- **Test:** existing tests; assert one insert call.
- **Done:** `resolveOpenHumanReviewFindings` builds every record first and writes them with one `insertEvidenceRecords` call.

---

## Nice to have

### [x] F1. Migrations run before the build on Vercel

- **Done (2026-12-22):** build first, then migrate.
- **Where:** `scripts/vercel-build.mjs:8-12`
- **Failure case:** A migration applies, then `next build` fails. Production keeps the old code on the new schema.
- **Fix:** run `npm run build` first and `db:migrate` after it succeeds (still before promotion), and keep migrations
  additive so old code survives either order.

### [x] F2. The queue gate SQL is a second copy of the TS count

- **Done (2026-12-22):** `scripts/queue-gate.sql` is used by the workflow and checked against the TS count in `test:db`.
- **Where:** `.github/workflows/assessment-worker.yml:330-342`, `packages/db/src/repo/assessment-jobs.ts`
  (`countActiveAssessmentJobs`), `src/server/assessment/exception-expiry.ts`
- **Failure case:** A job state added in TS but not in the YAML (or the reverse) makes the scheduled drain skip or run
  for nothing. The exception-expiry text comparison is correct today because the only writer
  (`normalizeExpiryInstant`) emits one UTC form.
- **Fix:** put the gate query in `scripts/queue-gate.sql`, run it with `psql -f` in the workflow, and add a test that
  runs the same file against the test DB and matches `countActiveAssessmentJobs`.

### [x] F3. Finished planning documents

- **Done (2026-12-22):** both files deleted; the decisions moved to `docs/rgaa-coverage.md`.
- **Where:** `PROMPT.md`, `docs/rgaa-coverage-plan.md`
- **Fix:** `docs/ai/platform-direction.md:426` leaves "keep or delete `PROMPT.md`" as an open decision; the direction is
  recorded there, so deleting it is the recommendation (your call). `rgaa-coverage-plan.md` reports phases 0–3 built;
  move its "Decisions" section into `docs/rgaa-coverage.md` and delete the plan. Keep
  `docs/assessment-timeline-plan.md`: it still has unbuilt parts and open questions.

### [x] F4. Patch-level dependency bumps

- **Done (2026-12-22):** every patch and minor within range updated; overrides clear the remaining advisories.
- `next` 16.5.3, `eslint-config-next` 16.5.3, `ai` 7.1.17, `pg-boss` 12.43.0, `isomorphic-git` 1.45.16,
  `@sentry/nextjs` 11.29.0, `@playwright/test`/`playwright-core` 1.66.1, `html-validate` 11.30.0, `radix-ui` 1.9.1.
  Run `npm update` for these, then the full gate and `npm run test:db`.

---

## Leads (not confirmed)

- Fixed: the two webhook e2e specs failed because a database helper loaded `.env.local` mid-spec and later deliveries
  were signed with the developer's own webhook secret. All 44 specs pass.
- Fixed: `assessment_job_events` has an index on `at` (migration `0016`).

- Fixed: AI review jobs now send the same heartbeat as scans (`startHeartbeat` in `assessment-worker.ts`).
- Fixed: `sessionCookieIsSecure` follows Auth.js's `AUTH_URL ?? NEXTAUTH_URL` precedence, parses the scheme, and is
  passed to Auth.js as `useSecureCookies`, so sign-in and every `getToken()` reader use one decision.

## Not checked

- Not run: the real GitHub connect flow, and the worker workflow and Vercel Schedule on real infrastructure.
- Not read: `packages/analysis-core/src/checks/families/*`, `packages/analysis-core/src/runtime/custom-checks/*`,
  `packages/analysis-core/src/runtime/incomplete-resolver.ts`, most of `packages/analysis-core/src/runtime/scan.ts`,
  `src/server/assessment/assessment.ts` (`reconcileAssessment`), `src/server/assessment/ai-fix.ts`,
  `src/server/actions/remediation-ai.ts`, `src/server/actions/requirement-reviews.ts`, `src/ai/*` (only checked for
  timeouts and output caps), and most UI components under `src/app` and `src/components`.
- Read in part: `assessment-findings.ts` (resolution rules), `remediation-verify-worker.ts` (verdicts), `deriveRequirementStatus`
  and `runtime-coverage.ts`. The "AI never sets statuses" boundary was not audited.
- Vercel project settings, GitHub App permissions and the repository secrets themselves.

## Known limits left by the reviews

- A cancel accepted between the apply commit and the job's completion shows "cancelled" although the results are saved.
- `DB_DEBUG=1` prints query arguments to the console; it is opt-in, for local debugging.
- When the OS cannot resolve the database host, `connectHost` asks public DNS (8.8.8.8, 1.1.1.1) for its name.
- The scheduled gate compares expiries as text. Checked and safe: they are always stored as UTC ISO strings.
- `redactSecrets` misses a URL password that contains an unencoded `/`, which is not a valid URL.
