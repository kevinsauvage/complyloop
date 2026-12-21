# Plan: correct and raise RGAA 4.1.2 test coverage

Status: **Phases 0, 1, 2 and 3 built (2026-12-18).** Reviewed on 2026-12-18 against the code, axe-core 4.14.1 (measured in Chromium)
and the official page (258 tests). Baseline: [rgaa-test-coverage.md](./rgaa-test-coverage.md): of the 130 tests in
the 59 criteria first classed automated, 16 covered, 74 partial, 40 not covered. Criterion view:
[rgaa-coverage.md](./rgaa-coverage.md).

The audit found that some requirements pass without being checked, and some fail for things RGAA does not ask.
Those are fixed first (Phase 0). New detection comes after.

## Principles

- Only a deterministic check may emit `violation`. Anything inferred emits `warning` (`needs_review`). Today this
  holds for runtime heuristics (`runtime/findings.ts:131`) but not for AST heuristics (Phase 0.4).
- A check that could not run must give `unable_to_verify`, never `passed`, consistent with the domain-model rule for
  failed measurements. Today a dormant axe rule or a failed probe gives `passed` (Phase 0.1, 0.2).
- A check fails a criterion only for what that criterion's official test asks. Best-practice rules map to a WCAG
  control or emit warnings.
- AI never sets a status. It may draft a suggestion with provenance; a person decides and the status records
  `determination: human_review`. The draft is never evidence.
- A test counts as covered only with fixtures that fail before and pass after, at least one per official test id.

## Phase 0: stop false results (no new detection)

Built: 0.1 (experimental axe rules run in a dedicated pass; weak or deprecated rules retired and their requirements
made manual; `audio-caption` and `duplicate-id` keep their AST findings on rendered routes), 0.2 (a failed probe gives
`unable_to_verify`, keeps open findings open, and makes a re-verification inconclusive), 0.3, 0.4, 0.5 (all nine rows),
0.6 (`catalog/rgaa/official-tests.ts`) and 0.7 (requirement card). The two retired-in-place decisions:
`ctl-aria-roledescription` was deleted, `ctl-single-key-shortcuts` (RGAA 12.10, manual) was added.

| #   | Problem                                                                                                                                                                                                                                                                                                                                 | Evidence                                                                                                                                            | Fix                                                                                                                                                                                                                                  | Approval               |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| 0.1 | Checks fed only by axe rules that never run pass on every runtime audit: `no-orientation-lock` (13.9), `hidden-content` (10.8), `focus-order-logical` (12.8), `aria-roledescription` (7.1), `identical-links-purpose` (WCAG 2.4.9). `audio-caption` (4.1) and `duplicate-id` (8.2) lose their AST finding on rendered routes.           | `axe-page.ts` calls `axe.run` without `runOnly`; `requirement-status.ts:150`; `merge-findings.ts:47`; `kitchen-sink-engines.test.ts` "dormant" list | Per rule, see decision 1. Either run the rule in a small second pass with `runOnly` (the kitchen-sink test already proves each fires when forced), or remove the runtime claim so the AST finding stays, or make the control manual. | Decision 1             |
| 0.2 | A probe that throws or times out yields `passed`. `probeFailures` only feeds a UI count.                                                                                                                                                                                                                                                | `custom-checks/index.ts:96`; no use of `probeFailures` in status code                                                                               | Pass failed probe ids into the status input; a check whose probe failed on any audited page gets `unable_to_verify`.                                                                                                                 | Ask first: `contract/` |
| 0.3 | jsx-a11y-only "package twin" checks are dropped on rendered routes with no runtime twin: `no-autofocus`, `th-scope`, `redundant-role`, `noninteractive-tabindex`, `aria-activedescendant`. They then pass. `keyboard-interaction` is a partial twin: its jsx-a11y rules are dropped and only axe `scrollable-region-focusable` remains. | `merge-findings.ts:53`; no runtime emitter for these ids                                                                                            | Clear `packageTwinSource` on these five registry entries. For `keyboard-interaction`, keep the jsx-a11y findings on rendered routes.                                                                                                 | No                     |
| 0.4 | AST heuristic checks emit `violation` and can fail a requirement: `media-controls-present` (4.11), `table-summary` (5.1), `cryptic-content-alt` (13.5).                                                                                                                                                                                 | `media.ts:204`, `structure.ts:296`, `behavior.ts:514`; `isHeuristicCheck` not applied to AST findings                                               | Downgrade heuristic AST findings centrally, as the runtime adapter does; add a registry test that no heuristic check can produce `violation`.                                                                                        | No                     |
| 0.5 | Failures RGAA does not ask for (false failures). See the list below.                                                                                                                                                                                                                                                                    | Below                                                                                                                                               | Per item, decision 3.                                                                                                                                                                                                                | Decision 3             |
| 0.6 | Coverage claims are per criterion only.                                                                                                                                                                                                                                                                                                 | -                                                                                                                                                   | Add a data file in `catalog/rgaa/`: official test id to check ids, with Covered / Partial / Manual. A test validates it against the 258 official ids. Metadata only: no status change.                                               | No                     |
| 0.7 | The product implies a full audit.                                                                                                                                                                                                                                                                                                       | -                                                                                                                                                   | Requirement page shows "Checks N of M official tests" from the 0.6 file.                                                                                                                                                             | Decision 5 (wording)   |

The old Phase 0 item "link existing checks to RGAA" was mostly wrong. `keyboard-trap` (12.9), `hover-content`
(10.13), `supplementary-content-keyboard` (12.11), `media-controls-present` (4.11) and `non-text-contrast` (3.3)
are already RGAA controls. Only `label-in-name` and `identical-links-purpose` sit under WCAG codes.
`identical-links-purpose` is WCAG 2.4.9 (AAA), dormant, and does not match 6.1, so it stays out. `label-in-name`
(axe `label-content-name-mismatch`, runs) evaluates 6.1.5, 7.1.3 and 11.9.2, but one check maps to exactly one
control (`catalog-coverage.test.ts:153` and `:207`) and a control has one code (`contract/project-types.ts`). Linking
it to several criteria is decision 4, not a data edit.

False failures found (0.5):

| Check                                       | Criterion | Why it is wrong under RGAA                                                                                       | Evidence                            |
| ------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `autoplay-media` (AST)                      | 4.10      | Fails a muted autoplay video. 4.10.1 is about sound. axe `no-autoplay-audio` already handles muted and duration. | `media.ts:30`, no `muted` handling  |
| `table-caption` (AST)                       | 5.4       | Fails a data table with no caption. 5.4.1 only applies to tables that have a title.                              | `structure.ts:249`                  |
| `no-accesskey`                              | 12.10     | Fails any accesskey. An accesskey needs a modifier key, so it is not a single-key shortcut (12.10.1).            | `jsx-a11y-map.ts`, axe `accesskeys` |
| axe `label-title-only`                      | 11.1      | Fails a field labelled only by title. 11.1.1 accepts title.                                                      | `axe-map.ts:39`                     |
| axe `page-has-heading-one`, `region`        | 9.2       | 9.2.1 asks for header, nav, main, footer. It does not ask for an h1 or for all content in landmarks.             | `axe-map.ts:51`, `:102`             |
| `blockquote-cite`                           | 9.4       | Fails an empty blockquote with a cite attribute. 9.4.2 asks that block quotations use blockquote.                | `structure.ts:414`                  |
| `no-autofocus`                              | 13.2      | Autofocus does not open a window. 13.2.1 is about new windows without user action.                               | `controls.ts` (`ctl-no-autofocus`)  |
| `new-window-onload` (target=_blank warning) | 13.2      | A link click is a user action. Only the `window.open` on mount part matches 13.2.1.                              | `behavior.ts:241`                   |
| `media-keyboard-static`                     | 4.12      | Fails object or embed with no tabIndex or key handler; the browser focuses plugin content natively.              | `media.ts:224`                      |

## Phase 1: deterministic or near-deterministic

Built: 8.1.2 and 8.1.3 (doctype name, identifier and quirks mode, in the doctype probe), 8.10.2 (`dir-value`, `auto`
flagged), 1.1.7, 1.1.8, 1.2.5 and 1.2.6 (`embed-canvas-alt`, canvas removed from `nontemporal-media-alt`), 5.7.2 and
5.7.5 (`table-header-orientation` probe, reported under `table-headers`), 7.3.2 (`focus-removed`, flag only, detected as a
blur with no key or pointer input since the focus), 10.11.2 (`vertical-reflow`, flag only, not applicable when no text is
vertical). 13.9.1 was built in Phase 0.

Intent is a short English rendering of the official French question. "Det" can fail; "Flag" emits warnings only.

| Test              | Official intent                                                                                                                                 | Type                                            | Engine                                                                                                                                                                                                                                                                 | Fixture (fail / pass)                                                         | Risk                                                                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 8.1.2             | The doctype is valid.                                                                                                                           | Det                                             | Runtime DOM, next to the existing check in `scan.ts:215`: `document.doctype.name`, ids, `document.compatMode`. No raw HTML fetch needed.                                                                                                                               | `<!DOCTYPE foo>` / `<!doctype html>`                                          | Legacy HTML 4 and XHTML doctypes are valid; accept the W3C list.                                 |
| 8.1.3             | The doctype is placed before `<html>`.                                                                                                          | Det                                             | Same. The parser drops a late doctype, so it already shows as missing; only the message changes. [ASSUMPTION] until a fixture proves it.                                                                                                                               | doctype after `<html>` / normal page                                          | Low.                                                                                             |
| 8.10.2            | Each dir value is `rtl` or `ltr` (and relevant).                                                                                                | Det (value); manual (relevance)                 | Runtime DOM query on `[dir]`.                                                                                                                                                                                                                                          | `dir="rtl "`, `dir="right"` / `dir="rtl"`                                     | `dir="auto"` is valid HTML but not `rtl` or `ltr`: decision 6.                                   |
| 1.1.7, 1.2.6      | `embed type="image/…"`: informative has role="img" and a name (or adjacent link, or replace mechanism); decorative has aria-hidden and no name. | Det for "neither"; manual for which one applies | AST and runtime DOM, same pattern as `svg-name`: an embed image with neither informative nor decorative markup fails 1.1.                                                                                                                                              | bare `<embed type="image/png">` / with `aria-hidden="true"`                   | Adjacent link or replace mechanism must be accepted, else false failures.                        |
| 1.1.8, 1.2.5      | `canvas`: informative has role="img" and a name, or inner content, or adjacent link; decorative has aria-hidden and no name.                    | Det for "neither"                               | Same. Remove canvas from `nontemporal-media-alt` (4.8), which flags it today, or findings double. A "neither" finding fails one of the two tests either way; it lands on 1.1 (one check, one control), and a person reattributes it to 1.2 if the image is decorative. | bare `<canvas>` / `<canvas aria-hidden="true">`                               | Canvas used for charts with an external table; accept adjacent link.                             |
| 5.7.2, 5.7.5      | A header with scope (5.7.2) or a header role (5.7.5) has the orientation that matches its position.                                             | Det on simple tables only                       | Runtime DOM. Only tables with no rowspan or colspan; a th in `thead` or an all-th first row with `scope="row"` fails, and the reverse.                                                                                                                                 | `scope="row"` in thead / `scope="col"`                                        | Complex tables: skip them, never guess.                                                          |
| 7.3.2             | A script does not remove focus from an element that receives it.                                                                                | Flag first                                      | Extend the Tab walk in `custom-checks/focus.ts`: after focus lands, `activeElement` falls back to body with no key press.                                                                                                                                              | `onfocus="this.blur()"` / normal button                                       | Elements removed on focus, focus moved to a dialog. Promote to Det only after dogfooding.        |
| 13.9.1 (det half) | Content is usable in both orientations.                                                                                                         | Flag first                                      | Fix 0.1 (run `css-orientation-lock`). It is experimental in axe: start as Flag.                                                                                                                                                                                        | `@media (orientation: portrait) { body { transform: rotate(90deg) } }` / none | Experimental rule.                                                                               |
| 10.11.2           | Content whose reading direction is vertical stays usable at 256 px height without vertical scrolling.                                           | N/A fact, then Flag                             | Runtime: detect `writing-mode: vertical-*` on text. None: record a not-applicable fact (existing applicability observations). Some: reuse the reflow probe at 256 px height.                                                                                           | vertical-rl block that scrolls / none                                         | A 256 px probe on normal pages would flag almost every site; never run it without vertical text. |

Already done, no work: 11.8.2 (`optgroup`), 12.1.1 (`multiple-ways`, site level, warning).

## Phase 2: flag for review only (tune on dogfood sites first)

Built (all heuristic, never fail a requirement): `css-hover-reveal` (10.14), `css-animation` (13.8.1, read before axe
shortens animations), `sitemap-links` (12.3.2, sitemap page seeded first in the link crawl, not applicable when no
route links to one), `table-header-cells` (5.6), `orientation-content` (13.9.1, only on pages with an orientation
media query, because other differences come from width), `required-field-marker` (11.10.1, 11.10.2), `format-hint`
(11.10.5), `fake-list` (9.3), `label-position` (11.4, RTL aware), `text-zoom` (10.4, doubles every font size in place
because headless Chromium has no text-only zoom), `lang-mismatch` and `lang-parts-mismatch` (8.4.1, 8.8.1, with
tinyld, flag only), `css-color-background` (10.5, declared colour and background compared along the ancestor chain,
skipped when a style sheet is unreadable). None has run on a real site yet: tune them on the portfolio and storefront
projects.

| Test                     | Official intent                                                                                                          | Engine                                                                                                                                                                                                                | Fixture                                                    | Risk                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 10.14.1, 10.14.2         | Content shown on CSS hover also shows on focus or activation, and the reverse.                                           | Extend `hover-content` (it already compares hover and focus reveal for `[title]`, `[data-tooltip]`, `[aria-haspopup]`, 8 triggers). Add CSSOM scan for `:hover` rules without a matching `:focus` or `:focus-within`. | `.a:hover .tip{display:block}` only / with `:focus-within` | Cross-origin style sheets are unreadable; unknown means review, never pass.       |
| 13.8.1 (CSS part)        | Moving content started automatically lasts 5 s or less, or can be paused, hidden, or shown in full.                      | Runtime `document.getAnimations()`: infinite or over 5 s. Pause control cannot be proven.                                                                                                                             | infinite keyframes / 2 s animation                         | `axe-page.ts` disables animations during the axe pass: read animations before it. |
| 12.3.2                   | Links on the HTML "plan du site" page work.                                                                              | Site level: fetch the page found as `sitemapHref`, run the existing link check on its links (SSRF guard applies).                                                                                                     | sitemap page with a 404 link / all 200                     | An extra fetch per audit. Not sitemap.xml.                                        |
| 5.6.1 to 5.6.4           | Header cells of data tables are th, columnheader or rowheader.                                                           | Runtime DOM: a table judged as data (heuristic) with no header cell, or a bold first row in td.                                                                                                                       | data table with all td / with th                           | Data versus layout table is a guess.                                              |
| 13.9.1 (content half)    | The content stays the same in portrait and landscape.                                                                    | Two extra viewports, compare visible text and controls.                                                                                                                                                               | content hidden in landscape / same                         | Two renders per page; responsive menus differ by design.                          |
| 11.10.1, 11.10.2         | Required fields are marked before submit, visibly and in the label or linked text.                                       | Runtime DOM: `required` or `aria-required` with no visible marker in the label or described-by text (multilingual marker list).                                                                                       | required field, bare label / label with "*"                | Which fields are required is unknown; only the second half is checkable.          |
| 11.10.5                  | Required data format is stated visibly before submit.                                                                    | Runtime DOM: `pattern`, date or similar input with no visible hint.                                                                                                                                                   | `pattern` with no hint / with hint                         | Many formats are obvious.                                                         |
| 9.3.1, 9.3.2             | Visual lists use list markup.                                                                                            | Runtime text: runs of lines that start with a bullet or a number, outside lists.                                                                                                                                      | `<p>• a<br>• b</p>` / `<ul>`                               | Text heuristics.                                                                  |
| 11.4.1 to 11.4.3         | Label next to its field; above or start side for text fields, below or end side for checkbox, radio, switch (RTL aware). | Runtime geometry.                                                                                                                                                                                                     | label far from field / adjacent                            | Layout variety; many false flags.                                                 |
| 10.4.1, 10.4.2           | Text at 200 % stays complete and readable.                                                                               | Runtime: root font size 200 %, then measure clipping like the text-spacing probe. [ASSUMPTION] headless Chromium has no text-only zoom.                                                                               | fixed-height box clips / fluid box                         | Approximates text zoom only for rem and em sizes.                                 |
| 8.4.1, 8.8.1 (relevance) | The language code matches the text.                                                                                      | Language detection library.                                                                                                                                                                                           | lang="en" on French text / matching                        | New dependency (decision 7); short texts.                                         |
| 10.5.1 to 10.5.3         | A text colour declaration comes with a background declaration, and the reverse.                                          | CSSOM cascade analysis.                                                                                                                                                                                               | `color` with no background anywhere / both                 | Very noisy. Recommend deferring.                                                  |

## Phase 3: a person decides

Relevance and equivalence: 1.3, 1.4, 1.7, 2.2, 4.2, 4.4, 4.6, 4.9, 5.2, 5.5, 6.1.1 to 6.1.4, 7.1.2, 8.6, 9.1.2,
11.2, 11.7, 11.8.3, 12.3.1, 12.3.3, 13.4, 13.6. Colour-only and shape or position cues: 3.1, 10.9, 10.10. Content
present with CSS off: 10.2 (10.3 already has `css-off-understandable`). Media content: 4.1.2, 4.1.3, 4.5, 13.7.
Session limits: 13.1.4.

Options: (a) stay manual, as now; (b) AI drafts a suggested verdict with its reasoning, a model id and a timestamp;
a person accepts or rejects it; the status is set by that person.

### Phase 3 design (proposal, 2026-12-18; decisions 8 and the answers below fix what is open)

Today a manual requirement is decided by a person: "mark passed" (with a note) or a documented exception, only for
controls with no check (`markRequirementPassedAction`). A person cannot record a failure on a manual requirement.

**What the AI is given.** A review pack per requirement: the extracts the criterion needs, taken from the live page by a
runtime visit (not from the stored findings), each with its selector, page URL and surrounding context. Three kinds:

1. Text only: link text and context (6.1.x), page title (8.6), headings (9.1.2), labels (11.2), legends (11.7), error
   and help text (11.8.3), sitemap and search wording (12.3.x), consistency items (13.4, 13.6).
2. Needs an image or a rendering: image alternatives (1.3, 1.4, 1.7), media alternatives (4.2, 4.4, 4.6, 4.9), table
   titles and summaries (5.2, 5.5), colour-only and shape cues (3.1, 10.9, 10.10), content with CSS off (10.2). These need
   a vision-capable model; the page text stays the baseline.
3. Cannot be judged honestly from a page capture: what a video or audio says (4.1.2, 4.1.3, 4.5, 13.7) and session-limit
   behaviour (13.1.4). They stay manual.

**What the AI returns** (validated against a schema, never free text): a verdict (`looks_ok`, `looks_wrong`, `unsure`),
a confidence, one short reasoning, and a list of observations, each tied to an element of the pack (so a person can
open exactly what the model judged). `unsure` is the default when the pack is thin or the model is not vision-capable.

**What is stored.** A new append-only table of AI reviews per requirement: the verdict, observations, reasoning, model
id, feature id, timestamp, the pack (extracts, image URLs and hashes, not screenshots), and the person's decision
(`open`, `accepted`, `rejected`, `superseded`, by whom, when). It needs a Drizzle migration and a contract type, both
ask-first under `AGENTS.md`.

**What a person does.** Reads the reasoning and the observations next to the live element, then accepts or rejects.
Accepting `looks_ok` records a human pass (existing mechanism, with the AI review linked in the note and evidence).
Accepting `looks_wrong` is the new part, see question 3. Nothing is applied without that click, and the status is
never derived from the AI output.

**Guardrails.** Page text is untrusted input: neutralised like finding context, never able to carry instructions; the
org's BYOK gateway config is used (no operator fallback billing a customer); the pack is size-capped; a failed or
unparseable call produces no review; the requirement keeps its status; the review is shown with its provenance and
confidence everywhere. A reviewer's decision is sticky exactly like a human pass today.

**Quality bar before it is turned on.** A fixture set of known-good and known-bad pages per criterion kind, run
against the configured model, with the agreement rate recorded; criteria whose agreement is poor stay manual.

## Runtime cost

Probes run one after another on each page, each capped at 60 s (`custom-checks/index.ts:94`). The run logs
`[timing]` per stage. Before Phase 1 ships, record those lines on the portfolio and storefront projects, then
again after each new probe. Expected additions: one small axe pass for forced rules (0.1), one DOM query each
for 8.1.2, 8.10.2, 1.1.7, 1.1.8, 5.7.2; extra viewports for 10.11.2 (only with vertical text) and 13.9.1 (two
renders, Phase 2). [ASSUMPTION] the worker time limit per assessment is not documented here; check it before
adding viewports.

Measured on 2026-12-18 (Chromium, one page each, the Phase 1 and Phase 2 probes run on their own): oruva.store,
accessibilite.numerique.gouv.fr, gov.uk, Wikipedia (English and Arabic, a large table page), service-public.fr, GitHub
login, lemonde.fr and Hacker News. Every probe took under 45 ms; the whole set stayed under about 250 ms per page,
and the slowest were `text-zoom`, `css-hover-reveal` and `css-color-background` on style-heavy pages. Page load and
axe still dominate, so no viewport or time-limit change was needed.

The same runs tuned four probes against false flags: `css-color-background` now reports only the topmost element of
a chain, `css-hover-reveal` ignores a rule that restyles the hovered element itself, and `label-position` ignores a
visually hidden label or a native control hidden behind a styled one. Flags that remained were real or arguable
(an infinite pulsing dot, a tooltip shown on hover only, required fields with no marker), all as warnings.

## Data and migration impact

- Status changes after Phase 0 are real: some requirements go from `passed` to `failed`, `needs_review` or
  `unable_to_verify` on the next run. Each change writes evidence (append-only). Pre-launch: re-run the local
  assessments, no rollout step.
- Re-coding or splitting a control changes criterion rollups and the WCAG presets that name control ids
  (`catalog/wcag/presets.ts`). A new control creates a requirement row in every project.
- A retired check closes its open findings as "Check retired" (`server/assessment/assessment.ts`).
- Changing AST checks changes the engine signature (`checks/registry.ts`), so reused scans are invalidated.

## Verification

Per check: fixtures for each official test id (failing and passing), `npx vitest run <file>`, then
`npm run verify:gate`. Run each runtime change against the portfolio and storefront projects and read every
flagged item before shipping (false positives hurt trust more than gaps). For 0.1, extend
`kitchen-sink-engines.test.ts` so each formerly dormant check either fires in the production wiring or is no
longer `runtime_only`.

## Decisions (answered 2026-12-18)

Context: pre-launch, local only, and work quantity is not a criterion (see `CLAUDE.md`). Every phase is in scope.

1. **Dormant rules (0.1): turn them on for real**, as checks that can fail. No "warnings first" stage. Rules too weak
   to decide (`hidden-content`, `focus-order-semantics`) make their requirement manual. Deprecated rules stay off, with
   the replacements listed under 0.1. Then read the results on the portfolio and storefront projects.
2. **Probe failure (0.2): a crashed or timed-out probe gives `unable_to_verify`.** Approved to edit
   `contract/requirement-status.ts`.
3. **False failures (0.5): fix them directly**, one by one, following the per-row list in 0.5. A false positive means
   fixing ComplyLoop.
4. **Multi-criterion checks: one check per requirement.** The test map (0.6) records which official tests each check
   covers; statuses are unchanged.

5. **Requirement page wording: "Checks N of M official tests"**, counting partial as checked, with a link to the
   test list. The numbers come from the test map (0.6).
6. **`dir="auto"` under 8.10.2: flag for review only.**
7. **Language detection (8.4.1, 8.8.1): add the dependency, flag-only**, never a failure. Two uses, which meets the
   AGENTS.md rule.
8. **Phase 3: AI drafts, a person confirms.** The AI proposal carries reasoning, model id and timestamp; the status is
   set only by a person.

9. **13.9.1: render each page in both orientations and compare** visible text and controls, plus the orientation-lock
   detection. Measure the worker time on the portfolio and storefront projects before shipping.

10. **Phase 3 scope: text and image criteria.** Media content (4.1.2, 4.1.3, 4.5, 13.7) and session limits (13.1.4) stay manual.
11. **Phase 3 inputs: captured at draft time**, extracts stored with the review, no screenshots kept; images fetched
    through the SSRF guard and not stored.
12. **Phase 3 negative verdict:** accepting `looks_wrong` creates a human-review finding (new analyzer id) and the
    requirement fails because of it; the finding goes through normal remediation, but an automated re-audit cannot verify it: a person clears it by accepting a new `looks_ok` review or marking the requirement passed. Fixing it with AI always uses the organization's own key.
13. **Phase 3 trigger: on demand** per requirement plus "draft all open", cached by a hash of the pack.

All four phases are built. The ask-first parts of Phase 3 (migration `0013`, contract changes) were approved.

### Phase 3: what was built

- **Criteria** (`catalog/rgaa/review-criteria.ts`): the 16 manual controls a page capture can judge: 1.3, 1.4, 1.7, 2.2,
  5.2, 5.5, 8.6, 11.2, 11.7, 11.9, 4.9, 12.3, 10.2, 10.9, 10.10, 3.1. Criteria with no manual control (6.1.x, 9.1.2,
  11.8.3, 12.3.1 and 12.3.3, 13.4, 13.6 beyond the cryptic-content control) have nothing to attach a review to; 4.2, 4.4
  and 4.6 stay manual because a capture cannot show what a video or audio says.
- **Capture** (`runtime/review-capture.ts`, `review-pack.ts`): visits the project's routes through the same navigation
  guard as an audit (`runtime/navigation-guard.ts`), extracts elements per pack kind, and takes a transient JPEG per image
  element for a vision model. Nothing but extracts is stored.
- **Draft** (`src/ai/requirement-review.ts`): schema-validated verdict, confidence, reasoning and observations. A vision
  criterion without pictures (text-only model) is capped at `unsure`. Only the organization's own key is used.
- **Storage:** `requirement_ai_reviews` (status `queued|ready|failed|accepted|rejected|superseded`), job trigger
  `review_requirement`, evidence kind `requirement_ai_review`.
- **Decision** (`decideRequirementReviewAction`, `project.decide`): accept `looks_ok` records a human pass linked to the
  review; accept `looks_wrong` creates a human-review finding (analyzer `human-review`, site location) and the manual
  requirement derives `failed` from it; reject only closes the draft. An `unsure` draft can only be rejected. A later
  human pass, or an accepted `looks_ok`, closes the open human-review findings.
- **Fixture sanity check (2026-12-21, by Claude reading the fixtures, not a model run):** all 16 expected verdicts in
  `scripts/review-eval-fixtures.ts` match what a careful reviewer would give (8 controls, one ok and one wrong each).
  This is not the agreement-rate gate: it tests the fixtures, not the configured model or the prompt. Gaps: the
  fixtures cover 8 of the 16 review controls (none for `ctl-captcha-alt`, `ctl-css-disabled-content`,
  `ctl-image-description-relevant`, `ctl-info-not-color-only`, `ctl-nontemporal-media-alt-relevant`,
  `ctl-sensory-rule-relevant`, `ctl-sitemap-relevant`, `ctl-table-summary-relevant`), only one uses an image, and every
  pair is clear-cut, so none sits near a verdict boundary.
- **Not done:** the agreement-rate eval (`npm run review:eval`) has no result. Free gateway models fail it (no
  structured output, or too slow); it needs a paid model with vision, such as `anthropic/claude-haiku-5.5`. Retention
  of old review rows.
