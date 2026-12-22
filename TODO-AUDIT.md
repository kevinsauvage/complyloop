# TODO: whole-repo review (2026-12-22)

Second full review, after every item of the first audit shipped (that list is in `git log`). Ticked items are
fixed in the code; delete them once they ship.

**Load assumed:** one operator, a few orgs and repos, two scans at once on one Actions runner.

**Proof:** **Ran** = reproduced through the real engine, a local browser or the `complyloop_e2e` database.
**Read** = follows from the code, not executed. Unproven suspicions are under "Leads".

**Ask first** = touches `drizzle/`, `src/core/` or `packages/analysis-core/src/contract/`.

**Start with** B1 (the audit can write to the audited site), then A1 to A4 (false "passed"), A5 to A9 (false failures),
B2 and B3. The theme is trust: a result must not say "passed" for something nobody checked, or "failed" for correct code.

Paths starting with `checks/`, `runtime/` or `jsx-a11y-scan.ts` are under `packages/analysis-core/src/`.

---

## A. Must fix: wrong results

### [x] A1. A comment in the audited repo can hide findings (Ran)

- **Where:** `jsx-a11y-scan.ts:145` (`linter.verify`)
- **Why:** ESLint obeys comments in the scanned code. `/* eslint-disable */` or
  `/* eslint jsx-a11y/alt-text: off */` removes the finding, the file still counts as scanned, and the check can pass.
- **Fix:**
  1. Set `linterOptions: { noInlineConfig: true }` in `FLAT_CONFIG`.
  2. Test a disable block, a disable-next-line and a rule-off comment: each must still report the finding.

### [x] A2. A file that does not parse counts as scanned (Ran)

- **Where:** `jsx-a11y-scan.ts:149` (`if (!message.ruleId) continue`), and our own checks in `scan.ts`
- **Why:** A syntax error arrives as a message without a rule id and is skipped. In the test, a broken file lost its
  missing-alt finding, and a badly broken one also lost its heading and button findings, because the TypeScript parser
  guesses its way past errors. The file is still in `filesScanned`, so those checks can pass.
- **Fix:**
  1. Return the parse failure from both passes (TypeScript lists its own syntax errors for the file).
  2. Mark source checks as "not run" for the assessment (same path as `failedCheckIds`).
  3. Show the file path in the run, and test with one broken file.

### [x] A3. A page with an embedded video is "not applicable" for captions (Ran)

- **Where:** `runtime/applicability.ts` (looks only at `video, audio, track`), `merge-findings.ts`
- **Why:** With only an iframe on the page, `video-caption` and `audio-caption` are observed as not applicable. The
  source scan does warn about a YouTube iframe, but that warning is dropped once the page is rendered. The requirement
  leaves the pass rate although nobody checked the video.
- **Fix:**
  1. Treat any `iframe`, `object` or `embed` as "media cannot be excluded" for the media checks.
  2. Look inside open shadow roots too.
  3. Test: page with a video iframe → no "not applicable" observation.

### [x] A4. Checks that tested nothing, or only part, count as run

- **Forms with `noValidate`** (Ran; `runtime/custom-checks/form-submit-probe.ts`): they are skipped, yet
  `form-error-association` (RGAA 11.10) reports no failure and counts as run. React Hook Form projects often use
  `noValidate`. Only the first form of a page is ever submitted.
- **Link crawl that stopped early** (Read; `runtime/scan.ts:475`): `linkCheckRan` is true whenever the crawl returned.
  `truncated` only keeps old findings open; it does not stop a pass, so `broken-link` (RGAA 6.2) can pass on a partial
  crawl.
- **Fix:**
  1. Let a probe return "not tested" as well as "no violation", and send it to the "not run" list.
  2. After B1, test every form (within a cap), and return "not tested" when a page's forms were all skipped.
  3. Let `broken-link` pass only when every link found on the audited pages got an answer. Do not use `truncated` alone:
     any site above the 25-page quota would then never pass. Do this together with C6.

### [x] A5. Correct focus styles are reported as violations (Ran)

- **Where:** `runtime/custom-checks/focus.ts:44` (`hasVisibleFocusIndicator`)
- **Why:** Only the focused element's own outline, shadow, border and background are compared. Three common, correct
  patterns fail `focus-visible` (RGAA 10.7): a ring on the parent with `:focus-within`, a ring on `::after`, and an
  underline or text colour change.
- **Fix:**
  1. Also compare `::before`, `::after`, `color`, `text-decoration`, and the same styles on a few ancestors.
  2. If none differs, compare a small screenshot of the area focused and unfocused before reporting a violation.
  3. Test the three patterns above plus a real missing indicator.

### [x] A6. The standard keyboard menu is reported as a violation (Ran)

- **Where:** `runtime/custom-checks/widget-keyboard.ts` (`menuIsViolation`)
- **Why:** The ARIA pattern puts one item in the Tab order (`tabindex="0"`) and the rest at `-1`, moved with arrow keys.
  Every `-1` item is reported (RGAA 7.3). Radix menus work this way.
- **Fix:**
  1. Judge the menu, not the item: fail only when no item can take focus at all (not a native control, no `tabindex`).
     Do not copy `tablistIsViolation`, which wants an item in the Tab order: a closed menu may have every item at `-1`,
     and that case is also reported today.
  2. Accept `aria-activedescendant` on a focusable menu, and test both patterns.
  3. Use a unique selector per item: today two bad items share `[role="menuitem"]` and merge into one finding.

### [x] A7. The heading resolver counts hidden headings (Ran)

- **Where:** `runtime/incomplete-resolver.ts:460` (`resolveHeadingOrder`)
- **Why:** Headings inside a `display:none` parent are included. A real jump from h1 to h4 was cleared, and a correct
  h2 to h3 was confirmed as a failure.
- **Fix:** keep only headings where `checkVisibility()` is true and no ancestor is `aria-hidden`; test both cases.

### [x] A8. Source checks fail correct React code (Ran)

Each case below produced a `violation`. Checks marked **stays** are not dropped when the page is rendered, so the
requirement stays "failed" until a person dismisses the finding.

| Check                                            | Correct code that fails                                                                     | Where                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------- |
| `input-label`                                    | wrapping label, `<Label htmlFor>`, `useId()` pair, `title`                                  | `checks/families/forms.ts:97`      |
| `heading-order`                                  | two components in a file, headings in ternary branches                                      | `checks/families/structure.ts:40`  |
| `duplicate-id` (**stays**)                       | same id in two ternary branches or two components                                           | `checks/families/structure.ts:429` |
| `list-structure`                                 | `<ul><NavItem /></ul>`                                                                      | `checks/families/structure.ts:88`  |
| `empty-th` (**stays**)                           | `<th>` with a labelled checkbox                                                             | `checks/families/structure.ts:205` |
| `button-name`, `tab-name` (`tab-name` **stays**) | `<Icon aria-label>`, `<svg role="img" aria-label>`, `<img alt={x}>`, `<FormattedMessage />` | `checks/families/names.ts`         |
| `new-window-onload` (**stays**)                  | `window.open` in a click handler, or in a listener added on mount                           | `checks/families/behavior.ts:179`  |
| `autocomplete-purpose` (**stays**)               | `name="name"` labelled "Project name", `type="url"` for a repository                        | `checks/families/forms.ts:550`     |
| `fieldset-legend` (**stays**)                    | `<Legend>` component                                                                        | `checks/families/forms.ts:435`     |
| `video-caption`                                  | muted decorative background video with `aria-hidden`                                        | `checks/families/media.ts:122`     |

- **Why:** a static check should fail only what it can prove. An unknown component or two exclusive branches prove
  nothing, and false failures teach people to ignore the tool.
- **Fix:**
  1. Add one shared answer for "cannot tell" (unknown component, dynamic value) and report it as a warning.
  2. Compare ids and headings within one component and one branch only.
  3. For `new-window-onload`, flag only calls that run on mount, not functions merely defined or registered there.
  4. Add every row of this table as a "must not fail" test, next to a real failure for the same check.

### [x] A9. Site-level checks fail normal pages (Ran)

- **Where:** `runtime/site-level/checks.ts:71` and the help pattern used there
- **Why:** Radio buttons share a `name`, so "Small" and "Medium" are reported as one field with two labels
  (`consistent-labels`, RGAA 11.3). "Mes achats" contains "chat", so it is read as a help link (`consistent-help`).
- **Fix:**
  1. For radios and checkboxes, compare the group's legend, not each option.
  2. Match help words on word boundaries, and add the missing French words for help and search.
  3. Test both cases.

---

## B. Must fix: safety and server

### [x] B1. The audit can write to the audited site (Ran)

- **Where:** `runtime/custom-checks/block-writes.ts` (`withBlockedWrites`)
- **Why:** The form probe submits a real form and replaces `window.fetch` to block writes, but only after the page has
  loaded. A page that kept a reference to `fetch` at load (some libraries do) still sends its POST: the test server
  received it. An audit could create an account or send a message on a live site. Ordinary `fetch`, XHR, beacons and
  plain form posts were blocked correctly.
- **Fix:**
  1. Block at the network level while the form probe runs. The existing navigation guard already sees every request: give
     it a "read only" switch refusing anything but GET, HEAD and OPTIONS. Do not add a second route, which crashed the
     worker before.
  2. Keep the in-page guard as a second layer.
  3. Test a page that saves `fetch` at load, and assert that the server receives nothing.

### [x] B2. Three AI review requests at once can block the app (blocking Ran, code path Read)

- **Where:** `src/server/actions/requirement-reviews.ts:128` (`assertCanDraft` → `aiStatusForOrg`)
- **Why:** It asks for a second database connection while holding one in a transaction. The pool has 3. With three
  transactions doing this at once, a test was still blocked after 6 seconds. Other requests on that instance wait too.
- **Fix:**
  1. Pass the transaction to `aiStatusForOrg` (let it take an optional `drizzle` argument).
  2. Search for other `getDrizzle()` calls reachable from `withProjectTx`, `withOrgWrite` and `withOrgAiWrite`.
  3. Add a database test with three concurrent calls and a short timeout.

### [x] B3. A first scan with more than about 6,500 findings always fails (Ran)

- **Where:** `packages/db/src/repo/upsert-guard.ts:12` (`upsertPayloadRows`), `packages/db/src/repo/evidence.ts:55`
- **Why:** All rows go in one statement, and the driver stops at 65,534 parameters: 6,000 rows got past that limit, 7,000 gave
  `MAX_PARAMETERS_EXCEEDED`, for findings and for evidence. The job fails the same way on every retry.
- **Fix:**
  1. Insert in chunks of 1,000 rows inside the same transaction, in both helpers.
  2. Keep the guard that checks every row was written, summed over the chunks.
  3. Add a database test with 7,000 rows, rolled back.

### [x] B4. "Create pull request" ignores status and can erase someone's commits (Read)

- **Where:** `src/server/actions/pr.ts` (`createPullRequestAction`), `src/server/github/fix-branch.ts:291` (`force: true`)
- **Why:** The action never checks that the finding is still open, so a dismissed or fixed finding can get a PR. If the
  fix branch exists, it is force-reset: commits a reviewer pushed to it are lost from the branch.
- **Fix:**
  1. Refuse unless the finding is open and the remediation can still move to a PR.
  2. Before updating the branch, compare its head with the last commit ComplyLoop made. If it differs, stop and say so.
  3. Test: dismissed finding, resolved finding, branch with an extra commit.

### [x] B5. `npm run db:reset` can wipe production (Read)

- **Where:** `scripts/db-reset.ts`
- **Why:** It drops the whole schema of whatever `DATABASE_URL` points to, and `--confirm` is the only guard. A
  production URL in the shell is enough. `e2e:seed` already got a guard after it wiped the local dev database.
- **Fix:** refuse any host other than `localhost`/`127.0.0.1`, print host and database name, and require
  `--confirm <database name>`. Test the refusal.

---

## C. Should fix: correctness

### [x] C1. Bulk dismiss includes findings that are no longer on screen (Read)

- **Where:** `src/app/(app)/projects/[projectId]/findings/_components/findings-bulk-list.tsx`
- **Why:** `selected` is kept when the page or filter changes, because the list has no `key`. Select 3 on page 1, go to
  page 2, dismiss: the 3 hidden ones go too, while the text says "Bulk actions apply to this page only".
- **Fix:** use only selected ids that are in `items` for the counter and both forms; test by re-rendering with other items.

### [x] C2. AI patches cannot work on lines like `password={password}`

- **Where:** `src/lib/redact.ts` (Ran), `src/server/assessment/ai-fix.ts:108` and `:204` (Read)
- **Why:** The redactor turns `password={password}` into `password=***}`. The model then edits code that does not exist
  in the file, and a patch that touches such a line is refused as "looks like a credential". Login and account forms are
  exactly where accessibility fixes are needed.
- **Fix:**
  1. Keep the broad rule for logs. For source code, redact only quoted literal values and known token shapes.
  2. Test `password={password}`, `password: string` and `token={token}` (unchanged) and `password="hunter2"` (redacted).

### [x] C3. Some real secrets are not redacted (Ran)

- **Where:** `src/lib/redact.ts`
- **Why:** Stripe live keys (`sk_live_…`), AWS key ids (`AKIA…`), private key blocks and JWTs pass through unchanged, to
  the AI provider, logs and Sentry.
- **Fix:** add the four patterns, and a test per pattern. Do it together with C2.

### [x] C4. The "hidden by a decision" count is too high (Read)

- **Where:** `src/server/workspace/requirements-view.ts`, `packages/db/src/repo/findings.ts:284`
- **Why:** With several human decisions, findings are counted since the **earliest** decision for all controls. A
  finding from May shows as "new since the decision" on a control decided in June.
- **Fix:** give the query one date per control (join on a `VALUES` list), and test two controls with different dates.

### [x] C5. The live audit is ignored when no push came first (Read)

- **Where:** `src/server/github/webhook.ts` (deployment accepted only if its ref equals the last webhook job's ref)
- **Why:** On a project just connected, or redeployed after old jobs were deleted (30 days), there is no such job. The
  deployment is dropped and live results cannot pass requirements until the next push.
- **Fix:** with no earlier job, accept the deployment if its commit is the tracked branch's current head on GitHub.
  Test: first deployment, and an old deployment (still refused).

### [x] C6. The link crawl spends its quota on repeated links (Ran)

- **Where:** `runtime/site-level/link-check.ts:292-333`
- **Why:** Every occurrence of a link counts. Five pages sharing a five-link menu used 30 of the quota for 5 addresses,
  so on a real site most pages are never crawled.
- **Fix:** count a URL only when it is not in `visited` yet; test that shared navigation costs its distinct URLs.

### [x] C7. A late AI patch says "ready" when it was not kept (Read)

- **Where:** `src/server/assessment/ai-fix.ts` (`persistPatchCandidate`), `src/server/actions/ai-fix.ts`
- **Why:** If the remediation moved on meanwhile, the "patch ready" evidence is written, the suggestion is skipped, and
  the user is still told it is ready for review. Evidence can never be removed.
- **Fix:** re-check finding and remediation status first, write nothing if they moved on, and tell the user.

### [x] C8. A database error on a finding page looks like "not found" (Read)

- **Where:** `src/server/workspace/finding-detail-view.ts` (`requireFinding(findingId).catch(() => null)`), same in
  `evidence/export/route.ts`
- **Why:** Any failure becomes a 404 and is not reported, so an outage looks like deleted data.
- **Fix:** return null only for `PublicError`, as the next call in the same file does; rethrow the rest.

### [x] C9. The dashboard can hide open findings and regressions (Read)

- **Where:** `src/server/workspace/dashboard-view.ts`
- **Why:** It loads the 6 worst findings, then removes those outside the preset: after a preset change the list can be
  empty next to "12 open findings". Regressions are searched in the last 100 evidence rows only, so one large scan
  pushes them out.
- **Fix:** pass the scoped control ids to the findings query, and query regressions by evidence kind.

### [x] C10. Large exports can exceed the hosting limit (Read)

- **Where:** `evidence/export/route.ts`, `exportOrgDataAction` in `src/server/actions/org.ts`
- **Why:** Vercel limits a function response to 4.5 MB. An export holds up to 5,000 evidence rows per project, the
  organisation one also 5,000 findings per project, built in memory as one string.
- **Fix:** stream the JSON from a route, make the organisation export a route too, and test with 5,000 rows.

### [x] C11. Code snippets can break out of the pull request text (Ran)

- **Where:** `src/server/assessment/handoff.ts` (`buildDeveloperHandoff`)
- **Why:** The code fence is always three backticks. A snippet containing three backticks closes it, and the rest is
  rendered as Markdown in the PR. The other two exports already handle this. The same function also removes every blank
  line, so some lines run together.
- **Fix:** move `fencedBlock` to one shared helper used by all three exports, and join sections with real blank lines.

### [x] C12. Delete-organisation text contradicts itself (Read)

- **Where:** `src/app/(app)/org/_components/org-data-lifecycle.tsx`
- **Why:** The card says evidence is kept after deletion. The dialog, the server and the privacy page say it is erased.
- **Fix:** correct the card. In the same file, wrap `runExport` in `try/finally`: after a network error the button stays
  on "Exporting…".

### [x] C13. Small screen fixes (Read)

- [x] `finding-understand-card.tsx`: "Open exact line on GitHub" opens the branch, not the scanned commit, so the line is
      wrong once the file changes. Link to the commit that was assessed.
- [x] `runtime/review-capture.ts`: when the first page fills the item limit exactly, the other pages are never opened and
      the review does not say so. Set `truncated` when a page is left out.

### [x] C14. Smaller false reports from the live probes (Ran)

- [x] `keyboard-trap` warns on a page with two visible links, because links in a `display:none` menu are counted.
- [x] `media-keyboard` warns on a plain `<audio controls>`: the browser ignores synthetic key events. Use
      `page.keyboard.press`. The same audio element also raises `focus-removed`.
- [x] `dialog-keyboard` warns on a correct `showModal()` dialog, and on a non-modal cookie banner, which must not take
      focus. Its snippet also shows invented markup (`<ialog[role="dialog"] …>`).
- [x] `no-auto-refresh` matches "location" inside other words (`setAllocations`).
- [x] `cryptic-content-alt` reports the same `<p>:)</p>` twice.
- [x] Content inside iframes is not tested by axe: the page is flagged only as `frame-tested`. Inject axe in each frame
      the guard allows, or say so in the run.

---

## D. Performance

### [x] D1. A live audit takes about 300 s for 22 pages

- **Where:** `runtime/scan.ts`, `runtime/theme-conditions.ts`, `runtime/custom-checks/index.ts` (measured earlier:
  probes 110 s, theme and viewport conditions 113 s)
- **Why:** Pages run one at a time, and each runs axe about 7 times.
- **Fix, measuring after each step and checking that findings do not change:**
  1. Skip the light theme pass: the default browser theme is already light (Ran).
  2. Skip the dark pass when no stylesheet mentions `prefers-color-scheme` and no script reads it. Stylesheets from
     another domain cannot be read: then still run it.
  3. Run the target-size and forced rules in the first axe call.
  4. Read `axe.min.js` once per process, not once per page.
  5. Audit 2 pages at a time in separate contexts, and watch the runner's memory.

### [x] D2. Text search on findings loads far more than it shows (Read)

- **Where:** `src/server/workspace/findings-view.ts`, `loadFindingQueueIds` in `finding-detail-view.ts`
- **Why:** `?q=` loads up to 5,000 findings, their remediations, alerts and 100 evidence rows to show 25. The queue then
  searches the remediation list once per finding (up to 25 million steps).
- **Fix:** pass `includeEvidence: false` and `includeAlerts: false`, use a `Map`, then move the search to SQL by
  resolving the matching control ids from the catalog first.

### [x] D3. Smaller savings (Read)

- [x] `src/server/github/github-app.ts:71`: `createAppAuth` is rebuilt on each call, so its token cache is never used.
      Keep one per process.
- [x] Redundant indexes `assessments_project_id_idx` and `findings_project_status_idx`: other indexes start with the
      same columns. Drop them.
- [x] `runtime/html-validate-runtime.ts`: position lookup restarts from the top for each message. Index line starts once.

---

## E. Cleanup: less code, same behaviour

### [x] E1. Share the repeated server code (Read)

- [x] Accepting an AI "looks ok" review repeats `markRequirementPassedAction` (same pass, same two evidence rows). One
      helper, so the two can never differ.
- [x] The accept and reject evidence blocks in `requirement-reviews.ts` are near-copies.
- [x] `run-timeline.tsx` and `assessment-job-status-live.tsx` each have the same 3-second polling effect. One
      `usePolling` hook, which also stops on 401 and 404: today both retry forever.

### [x] E2. Share the repeated check code (Read)

- [x] `media.ts:219` and `:250`: two identical sets. `forms.ts:50` and `:143`: two identical sets.
- [x] Three walkers that find the enclosing group, and about 60 hand-written attribute reads next to a `stringAttribute`
      helper used once.
- [x] `namedElementFinding` (`names.ts:27`) could also serve `button-name`.
- [x] `list-structure` has branches with the same body.
- [x] `BROWSER_HELPERS` is copied in `widget-keyboard.ts` and `supplementary-content-keyboard.ts`; `backgroundRgb` is
      written twice in `non-text-contrast.ts` (`:200`, `:333`).

### [x] E3. Remove code nothing uses

- [x] `engines.scanFeatures`: written by `assessment-scan.ts`, read nowhere.
- [x] `parseRgb` in `non-text-contrast.ts`: only a test uses it.
- [x] `selectedPresetId` in `requirements-view.ts` always equals `defaultPresetId`; remove it and the props comparing
      the two.
- [x] `bodyContainsWindowOpen`: one branch compares an identifier to `"window.open"`, which can never be true.
- [x] `changeContextLink` in `dashboard-alerts-card.tsx`: its last `if` returns null, like the line after it.
- [x] `resolveJobAuthoritative`: no path found that queues a non-authoritative scan. Confirm, then remove that path.
- [x] `filterFindings`, `orderFindingsForList`, `orderedFindingIdsForQueue` and `FilterFindingsContext` in
      `src/core/filter-params/findings.ts`: unused since D2 moved the search to SQL; only tests call them, and `knip`
      fails on one.

- [x] `"pull_request"` in the `eventName` list of `src/core/assessment/assessment-jobs.ts`: nothing queues it, and such a
      job would now save its results.

### [x] E4. Trim comments in scripts

- [x] `scripts/*`.
- [x] `src/core/routes.ts`, `src/core/actions/validate.ts`, `src/core/assessment/assessment-helpers.ts`, and the stale
      comment at `src/core/assessment/assessment-jobs.ts:32`.

### [ ] E5. Update packages

- [x] `ssrf-guard` 1 → 2.3: it blocks more spellings of private addresses; the guard tests pass.
- [ ] `@vitejs/plugin-react` 6.4.0: npm refuses it, because an optional package it names needs Babel 8. Test tooling only;
      retry at the next release. `typescript` 7 and `eslint` 10 wait for the linked tools (see `TODO.md`).

---

## F. Found while fixing

- [x] "Create pull request" could never work: branch calls used `refs/heads/…` where GitHub expects `heads/…`.
- [x] A finding seen again kept its first explanation, even when the check now said something else.
- [x] Links the site refused or did not answer (rate limit, sign-in, timeout) were reported as broken.
- [x] Independent review: only the first loaded media player was tested, hover contrast stopped after 12 controls, a
      modal that focus never reaches passed, and sockets in frames and workers could still send. Logs could keep the end
      of a quoted secret, and `db:reset` accepted `?hostaddr=`.
- [x] Stricter-level contrast (AAA) and target size were only checked in some passes, never in the main one.

---

## Leads: closed

Each was reproduced or read again. Fixed: unique selectors, labels that wrap their field, contrast against the
surroundings, page restore after a probe, line counting, `reconcileControlFindings`, hover timeout, adopted stylesheets,
axe stylesheet cleanup, `header` and `footer` in an article, undecided dark results, the exit listener, failed DNS
answers, one report per payment block. Not bugs: French form errors are recognised, and the two audio-description checks
answer different criteria.

## Checked and fine

AI never sets a status by itself: a person must accept. Key encryption, tenant checks before and after locks, webhook
signature and installation pinning, private-address blocking including redirects, bounded sitemap reading, login
redirects, content security policy, role permissions.

## Not checked

- Not read, or only in part: the marketing and legal pages, parts of the settings and organisation screens,
  `src/components/ui`, the review-eval scripts, the end of `operations-check.ts`, and existing tests as a subject of
  their own.
- Not run for this review: the test suites, the full gate, and a screen-reader pass on the app.
- Not visible from the repository: Vercel settings, GitHub App permissions and secret values.

## Operator: not code

- [x] `AI_KEYS_ENCRYPTION_KEY` (same value in Vercel production and GitHub Actions) and `SENTRY_DSN` are set. Replacing the
      key means every organisation must enter its AI key again.
- [ ] Add an AI key (AI Gateway, OpenAI, Anthropic, Google Gemini or Mistral) in the organisation settings: until then,
      AI reviews have no key to run with. No provider has been tried with a real key yet.
- [ ] Two changes still need a review by someone other than their author: the last fixes made after the first audit's
      review (already live), and the job-queue fix.

## Known limits, accepted

- A cancel accepted between the apply commit and the job's completion shows "cancelled" although the results are saved.
- `DB_DEBUG=1` prints query arguments to the console; it is opt-in, for local debugging.
- When the OS cannot resolve the database host, `connectHost` asks public DNS (8.8.8.8, 1.1.1.1) for its name.
- The scheduled gate compares expiries as text. Safe: they are always stored as UTC ISO strings.
- `redactSecrets` misses a URL password that contains an unencoded `/`, which is not a valid URL.
