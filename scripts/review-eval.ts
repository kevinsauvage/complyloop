#!/usr/bin/env tsx
/**
 * Measures how often the configured model agrees with known-good and known-bad
 * pages, per review criterion. Poor agreement means the criterion should stay
 * manual. It spends tokens on your own key.
 *
 * Usage (set the key in your shell; never commit it):
 *   REVIEW_EVAL_GATEWAY_KEY=... REVIEW_EVAL_MODEL=anthropic/claude-sonnet-5-5 \
 *     npm run review:eval
 */
import { shippedCatalog } from "@complyloop/analysis-core/catalog/catalog";
import { reviewCriterionFor } from "@complyloop/analysis-core/catalog/rgaa/review-criteria";
import { withProbePage } from "@complyloop/analysis-core/runtime/custom-checks/playwright-page";
import { extractReviewPackItems } from "@complyloop/analysis-core/runtime/review-pack";
import { screenshotReviewItem } from "@complyloop/analysis-core/runtime/review-pack";

import { providerAiConfig } from "../src/ai/provider-model";
import {
  draftRequirementReview,
  modelAcceptsImages,
} from "../src/ai/requirement-review";
import { REVIEW_EVAL_FIXTURES } from "./review-eval-fixtures";

interface Tally {
  agree: number;
  disagree: number;
  unsure: number;
  failed: number;
}

async function main(): Promise<void> {
  const apiKey = process.env.REVIEW_EVAL_GATEWAY_KEY?.trim();
  const modelId = process.env.REVIEW_EVAL_MODEL?.trim();
  if (!apiKey || !modelId) {
    console.error(
      "Set REVIEW_EVAL_GATEWAY_KEY and REVIEW_EVAL_MODEL (for example anthropic/claude-sonnet-5-5).",
    );
    process.exit(1);
  }
  const config = {
    ...providerAiConfig("gateway", apiKey, modelId),
    providerOptions: { openai: { strictJsonSchema: false } },
  };
  const controls = new Map(
    shippedCatalog().controls.map((control) => [control.id, control]),
  );
  const tallies = new Map<string, Tally>();
  for (const fixture of REVIEW_EVAL_FIXTURES) {
    const criterion = reviewCriterionFor(fixture.controlId);
    const control = controls.get(fixture.controlId);
    if (!criterion || !control) throw new Error(`Unknown ${fixture.controlId}`);
    const { pack, images } = await withProbePage(fixture.html, async (page) => {
      // tsx compiles in-page functions with a helper the browser lacks.
      await page.evaluate("window.__name = (f) => f");
      const items = await extractReviewPackItems(page, criterion.pack);
      const shots = new Map<string, Uint8Array>();
      if (criterion.vision && modelAcceptsImages(modelId)) {
        for (const [index, item] of items.entries()) {
          const shot = await screenshotReviewItem(page, index, 400_000);
          if (shot) shots.set(item.id, shot);
        }
      }
      return { pack: items, images: shots };
    });

    const tally = tallies.get(fixture.controlId) ?? {
      agree: 0,
      disagree: 0,
      unsure: 0,
      failed: 0,
    };
    const result = await draftRequirementReview({
      control,
      criterion,
      pack,
      images,
      config,
      onError: (error) => console.error(String(error)),
    });
    if (!result) tally.failed += 1;
    else if (result.verdict === "unsure") tally.unsure += 1;
    else if (result.verdict === fixture.expected) tally.agree += 1;
    else tally.disagree += 1;
    tallies.set(fixture.controlId, tally);
    console.log(
      `${fixture.controlId} · ${fixture.name}: expected ${fixture.expected}, got ${result?.verdict ?? "no answer"}`,
    );
  }
  const allFailed = [...tallies.values()].every(
    (t) => t.agree + t.disagree + t.unsure === 0,
  );
  if (allFailed) {
    console.error(
      `\nEvery call to ${modelId} failed, so there is no agreement rate. Check the key, credit and model access above.`,
    );
    process.exit(1);
  }
  console.log(`\nModel: ${modelId}`);
  for (const [controlId, t] of tallies) {
    const total = t.agree + t.disagree + t.unsure + t.failed;
    console.log(
      `${controlId.padEnd(36)} agree ${t.agree}/${total}  wrong ${t.disagree}  unsure ${t.unsure}  failed ${t.failed}`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
