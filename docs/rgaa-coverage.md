# RGAA 4.1.2 coverage

Source of the criteria and tests: https://accessibilite.numerique.gouv.fr/methode/criteres-et-tests/
(106 criteria, 258 tests). All 106 criteria exist in the catalog (guarded by `official-criteria.test.ts`).

**This table is per criterion; the truth about tests is in [rgaa-test-coverage.md](./rgaa-test-coverage.md).**
"Automated" means a check evaluates at least part of the criterion. For the 59 criteria so
first classified, only 17 of their 130 official tests are fully covered and 89 partially; the rest are
not checked. The rules behind these choices: [Decisions](#decisions-answered-2026-12-18).

Phase 3 (2026-12-18): 16 of the manual controls (1.3, 1.4, 1.7, 2.2, 3.1, 4.9, 5.2, 5.5, 8.6, 10.2, 10.9, 10.10, 11.2,
11.7, 11.9, 12.3) can get an AI-drafted review that a person accepts or rejects. They stay "manual" in the table below:
the AI never decides, and a draft changes nothing until accepted.

State after Phase 0 (2026-12-18): 7.5, 8.10 and 13.3 are heuristic (their checks emit warnings only). 10.8 is manual
(its only check, axe `hidden-content`, was retired). 12.10 is manual too: `no-accesskey` and `no-autofocus` were
retired because WCAG 2.1.4 and 3.2.1 do not ask for what they flagged. 13.9 is automated: `css-orientation-lock` now runs in a dedicated
axe pass. Heuristic AST checks (`media-controls-present`, `table-summary`, `cryptic-content-alt`) can no longer fail a
requirement.

| Class     | Criteria | Meaning                                                                |
| --------- | -------- | ---------------------------------------------------------------------- |
| automated | 55       | a deterministic check (code and/or live page) can fail the criterion   |
| heuristic | 25       | a check only flags something for human review; it should never fail it |
| manual    | 26       | no check; a person decides                                             |

| Criterion | Official tests | Checks                                                                                                                      | How                                                       | Class     |
| --------- | -------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------- |
| 1.1       | 8              | img-alt, svg-name                                                                                                           | code + live page                                          | automated |
| 1.2       | 6              | decorative-ignored                                                                                                          | code + live page                                          | automated |
| 1.3       | 9              | -                                                                                                                           | manual                                                    | manual    |
| 1.4       | 7              | -                                                                                                                           | manual                                                    | manual    |
| 1.5       | 2              | captcha-alternative                                                                                                         | heuristic (flags for review)                              | heuristic |
| 1.6       | 10             | image-detailed-description                                                                                                  | heuristic (flags for review)                              | heuristic |
| 1.7       | 6              | -                                                                                                                           | manual                                                    | manual    |
| 1.8       | 6              | -                                                                                                                           | manual                                                    | manual    |
| 1.9       | 5              | figure-caption                                                                                                              | code + live page                                          | automated |
| 2.1       | 1              | iframe-title                                                                                                                | code + live page                                          | automated |
| 2.2       | 1              | -                                                                                                                           | manual                                                    | manual    |
| 3.1       | 6              | -                                                                                                                           | manual                                                    | manual    |
| 3.2       | 5              | color-contrast                                                                                                              | live page                                                 | automated |
| 3.3       | 4              | non-text-contrast, -                                                                                                        | heuristic (flags for review); manual                      | heuristic |
| 4.1       | 3              | audio-caption                                                                                                               | code, only on routes the live page did not render         | automated |
| 4.2       | 3              | -                                                                                                                           | manual                                                    | manual    |
| 4.3       | 2              | video-caption                                                                                                               | live page                                                 | automated |
| 4.4       | 1              | -                                                                                                                           | manual                                                    | manual    |
| 4.5       | 2              | audio-description-track                                                                                                     | heuristic (flags for review)                              | heuristic |
| 4.6       | 2              | -                                                                                                                           | manual                                                    | manual    |
| 4.7       | 1              | media-identification                                                                                                        | heuristic (flags for review)                              | heuristic |
| 4.8       | 2              | nontemporal-media-alt                                                                                                       | code + live page                                          | automated |
| 4.9       | 1              | -                                                                                                                           | manual                                                    | manual    |
| 4.10      | 1              | autoplay-media                                                                                                              | code + live page                                          | automated |
| 4.11      | 3              | media-controls-present, media-keyboard                                                                                      | heuristic (flags for review)                              | heuristic |
| 4.12      | 2              | media-keyboard-static                                                                                                       | code + live page                                          | automated |
| 4.13      | 2              | -                                                                                                                           | manual                                                    | manual    |
| 5.1       | 1              | table-summary                                                                                                               | heuristic (flags for review)                              | heuristic |
| 5.2       | 1              | -                                                                                                                           | manual                                                    | manual    |
| 5.3       | 1              | layout-table-linearization                                                                                                  | heuristic (flags for review)                              | heuristic |
| 5.4       | 1              | table-caption                                                                                                               | code + live page                                          | automated |
| 5.5       | 1              | -                                                                                                                           | manual                                                    | manual    |
| 5.6       | 4              | empty-th, table-header-cells                                                                                                | code + live page                                          | automated |
| 5.7       | 5              | table-headers, th-scope                                                                                                     | live page; code + live page                               | automated |
| 5.8       | 1              | layout-table-markup                                                                                                         | code + live page                                          | automated |
| 6.1       | 5              | link-explicit-heuristic                                                                                                     | heuristic (flags for review)                              | heuristic |
| 6.2       | 1              | anchor-name, broken-link                                                                                                    | code + live page; live page                               | automated |
| 7.1       | 3              | aria-role, aria-props, aria-required-attr, aria-roledescription, dialog-name, tab-name, summary-name, aria-activedescendant | code + live page; live page                               | automated |
| 7.2       | 2              | -                                                                                                                           | manual                                                    | manual    |
| 7.3       | 2              | keyboard-interaction, dialog-keyboard, tabs-keyboard, disclosure-keyboard, menu-keyboard, frame-keyboard                    | code + live page; heuristic (flags for review); live page | automated |
| 7.4       | 1              | -, -                                                                                                                        | manual                                                    | manual    |
| 7.5       | 3              | status-live, live-region-updates                                                                                            | code (warnings only); heuristic (flags for review)        | heuristic |
| 8.1       | 3              | doctype                                                                                                                     | live page                                                 | automated |
| 8.2       | 1              | duplicate-id, markup-nesting                                                                                                | code + live page; live page                               | automated |
| 8.3       | 1              | html-lang, consistent-lang                                                                                                  | code + live page; several pages                           | automated |
| 8.4       | 1              | html-lang-valid, lang-mismatch                                                                                              | live page                                                 | automated |
| 8.5       | 1              | document-title                                                                                                              | live page                                                 | automated |
| 8.6       | 1              | -, duplicate-page-title                                                                                                     | manual; several pages                                     | automated |
| 8.7       | 1              | lang-change                                                                                                                 | heuristic (flags for review)                              | heuristic |
| 8.8       | 1              | lang-parts, lang-parts-mismatch                                                                                             | live page                                                 | automated |
| 8.9       | 1              | aria-hidden-focusable, nested-interactive, presentation-role, redundant-role                                                | code + live page; live page                               | automated |
| 8.10      | 2              | dir-change                                                                                                                  | code (warnings only)                                      | heuristic |
| 9.1       | 3              | heading-order, empty-heading, p-as-heading, consistent-page-heading                                                         | code + live page; several pages                           | automated |
| 9.2       | 1              | page-heading, content-region                                                                                                | live page                                                 | automated |
| 9.3       | 3              | list-structure, fake-list                                                                                                   | code + live page                                          | automated |
| 9.4       | 2              | blockquote-cite                                                                                                             | code + live page                                          | automated |
| 10.1      | 3              | css-for-presentation                                                                                                        | live page                                                 | automated |
| 10.2      | 1              | -                                                                                                                           | manual                                                    | manual    |
| 10.3      | 1              | css-off-understandable                                                                                                      | live page                                                 | automated |
| 10.4      | 2              | meta-viewport, text-zoom                                                                                                    | code + live page                                          | automated |
| 10.5      | 3              | css-color-background                                                                                                        | live page (style sheets)                                  | heuristic |
| 10.6      | 1              | use-of-color                                                                                                                | live page                                                 | automated |
| 10.7      | 1              | focus-visible, -                                                                                                            | live page; manual                                         | automated |
| 10.8      | 1              | -                                                                                                                           | manual                                                    | manual    |
| 10.9      | 4              | -                                                                                                                           | manual                                                    | manual    |
| 10.10     | 4              | -                                                                                                                           | manual                                                    | manual    |
| 10.11     | 2              | reflow                                                                                                                      | live page                                                 | automated |
| 10.12     | 1              | text-spacing, text-spacing-runtime                                                                                          | code + live page; live page                               | automated |
| 10.13     | 3              | hover-content                                                                                                               | heuristic (flags for review)                              | heuristic |
| 10.14     | 2              | css-hover-reveal                                                                                                            | live page (style sheets)                                  | heuristic |
| 11.1      | 3              | input-label                                                                                                                 | code + live page                                          | automated |
| 11.2      | 6              | -                                                                                                                           | manual                                                    | manual    |
| 11.3      | 2              | consistent-labels                                                                                                           | several pages                                             | automated |
| 11.4      | 3              | label-position                                                                                                              | live page (geometry)                                      | heuristic |
| 11.5      | 1              | field-grouping                                                                                                              | code + live page                                          | automated |
| 11.6      | 1              | fieldset-legend                                                                                                             | code + live page                                          | automated |
| 11.7      | 1              | -                                                                                                                           | manual                                                    | manual    |
| 11.8      | 3              | optgroup                                                                                                                    | code + live page                                          | automated |
| 11.9      | 2              | button-name, -                                                                                                              | code + live page; manual                                  | automated |
| 11.10     | 7              | form-error-association, required-field-marker, format-hint                                                                  | code + live page; manual                                  | automated |
| 11.11     | 2              | -                                                                                                                           | manual                                                    | manual    |
| 11.12     | 2              | error-prevention                                                                                                            | heuristic (flags for review)                              | heuristic |
| 11.13     | 1              | autocomplete-valid, autocomplete-purpose                                                                                    | code + live page                                          | automated |
| 12.1      | 1              | multiple-ways                                                                                                               | heuristic (flags for review)                              | heuristic |
| 12.2      | 1              | consistent-nav                                                                                                              | several pages                                             | automated |
| 12.3      | 3              | sitemap-links                                                                                                               | live page (link crawl)                                    | automated |
| 12.4      | 3              | consistent-sitemap                                                                                                          | several pages                                             | automated |
| 12.5      | 3              | consistent-search                                                                                                           | several pages                                             | automated |
| 12.6      | 1              | landmark-one-main, landmark-unique, consistent-landmarks                                                                    | live page; several pages                                  | automated |
| 12.7      | 2              | bypass                                                                                                                      | live page                                                 | automated |
| 12.8      | 2              | positive-tabindex, noninteractive-tabindex, focus-order-logical                                                             | code + live page; live page                               | automated |
| 12.9      | 1              | keyboard-trap                                                                                                               | heuristic (flags for review)                              | heuristic |
| 12.10     | 1              | -                                                                                                                           | manual                                                    | manual    |
| 12.11     | 1              | supplementary-content-keyboard                                                                                              | heuristic (flags for review)                              | heuristic |
| 13.1      | 4              | no-auto-refresh                                                                                                             | live page                                                 | automated |
| 13.2      | 1              | new-window-onload                                                                                                           | code + live page                                          | automated |
| 13.3      | 1              | -, office-docs-alt-present                                                                                                  | manual; code (warnings only)                              | heuristic |
| 13.4      | 1              | -                                                                                                                           | manual                                                    | manual    |
| 13.5      | 1              | cryptic-content-alt                                                                                                         | heuristic (flags for review)                              | heuristic |
| 13.6      | 1              | -                                                                                                                           | manual                                                    | manual    |
| 13.7      | 3              | -                                                                                                                           | manual                                                    | manual    |
| 13.8      | 2              | no-blink-marquee, css-animation                                                                                             | code + live page                                          | automated |
| 13.9      | 1              | no-orientation-lock, orientation-content                                                                                    | live page (axe pass, two orientations)                    | automated |
| 13.10     | 2              | pointer-gesture                                                                                                             | heuristic (flags for review)                              | heuristic |
| 13.11     | 1              | pointer-cancellation                                                                                                        | heuristic (flags for review)                              | heuristic |
| 13.12     | 3              | motion-actuation                                                                                                            | heuristic (flags for review)                              | heuristic |

## Decisions (answered 2026-12-18)

From the four-phase plan that raised coverage (all built; the plan itself is in git history). Numbers such as 0.1 are its
items.

1. **Dormant rules (0.1): turn them on for real**, as checks that can fail. No "warnings first" stage. Rules too weak
   to decide (`hidden-content`, `focus-order-semantics`) make their requirement manual. Deprecated rules stay off.
2. **Probe failure (0.2): a crashed or timed-out probe gives `unable_to_verify`.** Approved to edit
   `contract/requirement-status.ts`.
3. **False failures (0.5): fix them directly**, one by one. A false positive means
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

### Phase 3: what was built

- **Criteria** (`catalog/rgaa/review-criteria.ts`): the 16 manual controls a page capture can judge: 1.3, 1.4, 1.7, 2.2,
  5.2, 5.5, 8.6, 11.2, 11.7, 11.9, 4.9, 12.3, 10.2, 10.9, 10.10, 3.1. Criteria with no manual control (6.1.x, 9.1.2,
  11.8.3, 12.3.1 and 12.3.3, 13.4, 13.6 beyond the cryptic-content control) have nothing to attach a review to; 4.2, 4.4
  and 4.6 stay manual because a capture cannot show what a video or audio says.
- **Capture** (`runtime/review-capture.ts`, `review-pack.ts`): visits the project's routes through the same navigation
  guard as an audit (`runtime/navigation-guard.ts`), extracts elements per pack kind, and takes a transient JPEG per image
  element for a vision model. Nothing but extracts is stored. An element without the title, label, alternative or
  description under review is left out: its absence belongs to another requirement.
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
