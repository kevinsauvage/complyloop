import type { Page } from "playwright-core";

import type { CheckId } from "../check-registry.ts";
import {
  CAPTCHA_TOKEN,
  RUNTIME_MATCHES_SRC,
} from "../patterns/multilingual.ts";
import {
  BROWSER_CAPTCHA_MATCH_SRC,
  BROWSER_COLLECT_CAPTCHA_SRC,
  captchaProbeBootstrap,
} from "./custom-checks/captcha-candidates.ts";
import { IS_LAYOUT_TABLE_SRC } from "./custom-checks/layout-table-linearization.ts";
import { HAS_VERTICAL_TEXT_SRC } from "./custom-checks/vertical-reflow.ts";

export interface ApplicabilityObservation {
  checkId: CheckId;
  fact: string;
  url: string;
}

const TEMPORAL_MEDIA_CHECK_IDS = [
  "video-caption",
  "audio-caption",
  "media-keyboard",
  "media-controls-present",
] as const satisfies readonly CheckId[];

const NONTEMPORAL_MEDIA_CHECK_IDS = [
  "media-identification",
] as const satisfies readonly CheckId[];

const CAPTCHA_CHECK_IDS = [
  "captcha-alternative",
] as const satisfies readonly CheckId[];

const VERTICAL_TEXT_CHECK_IDS = [
  "vertical-reflow",
] as const satisfies readonly CheckId[];

const SITEMAP_CHECK_IDS = [
  "sitemap-links",
] as const satisfies readonly CheckId[];

const LAYOUT_TABLE_CHECK_IDS = [
  "layout-table-linearization",
] as const satisfies readonly CheckId[];

export const APPLICABILITY_OBSERVABLE_CHECK_IDS = [
  ...TEMPORAL_MEDIA_CHECK_IDS,
  ...NONTEMPORAL_MEDIA_CHECK_IDS,
  ...CAPTCHA_CHECK_IDS,
  ...LAYOUT_TABLE_CHECK_IDS,
  ...VERTICAL_TEXT_CHECK_IDS,
  ...SITEMAP_CHECK_IDS,
] as const satisfies readonly CheckId[];

const APPLICABILITY_OBSERVABLE = new Set<string>(
  APPLICABILITY_OBSERVABLE_CHECK_IDS,
);

export function isApplicabilityObservableCheck(checkId: string): boolean {
  return APPLICABILITY_OBSERVABLE.has(checkId);
}

interface PageApplicabilityAbsent {
  temporalMedia: boolean;
  nontemporalMedia: boolean;
  captcha: boolean;
  layoutTable: boolean;
  verticalText: boolean;
}

export async function applicabilityObservationsForPage(
  page: Page,
  url: string,
): Promise<ApplicabilityObservation[]> {
  const absent = await page.evaluate(
    ({
      captchaSource,
      matchesSrc,
      collectSrc,
      matchSrc,
      isLayoutTableSrc,
      verticalTextSrc,
      probeSrc,
    }) => {
      const hasVerticalText = new Function(
        `return (${verticalTextSrc})`,
      )() as () => boolean;
      const { matchesPattern, collectCandidates, elementLooksLikeCaptcha } =
        new Function(`return (${probeSrc})`)()(
          matchesSrc,
          collectSrc,
          matchSrc,
        );

      const isLayoutTable = new Function(`return (${isLayoutTableSrc})`)() as (
        table: HTMLTableElement,
      ) => boolean;

      const captcha = new RegExp(captchaSource, "i");

      function hasCaptcha(): boolean {
        for (const el of collectCandidates(document)) {
          if (elementLooksLikeCaptcha(el, matchesPattern, captcha)) return true;
        }
        return false;
      }

      function hasLayoutTable(): boolean {
        for (const table of document.querySelectorAll("table")) {
          if (table instanceof HTMLTableElement && isLayoutTable(table)) {
            return true;
          }
        }
        return false;
      }

      function hasNontemporalMedia(): boolean {
        for (const el of document.querySelectorAll("embed, canvas")) {
          if (el.getAttribute("role") === "presentation") continue;
          if (el.getAttribute("aria-hidden") === "true") continue;
          return true;
        }
        return false;
      }

      // A frame or plugin can hold a player this page cannot see.
      function mayHoldMedia(root: Document | ShadowRoot): boolean {
        if (root.querySelector("video, audio, track, iframe, object, embed")) {
          return true;
        }
        return Array.from(root.querySelectorAll("*")).some(
          (el) => el.shadowRoot !== null && mayHoldMedia(el.shadowRoot),
        );
      }

      return {
        temporalMedia: !mayHoldMedia(document),
        nontemporalMedia: !hasNontemporalMedia(),
        captcha: !hasCaptcha(),
        layoutTable: !hasLayoutTable(),
        verticalText: !hasVerticalText(),
      } satisfies PageApplicabilityAbsent;
    },
    {
      captchaSource: CAPTCHA_TOKEN.source,
      matchesSrc: RUNTIME_MATCHES_SRC,
      collectSrc: BROWSER_COLLECT_CAPTCHA_SRC,
      matchSrc: BROWSER_CAPTCHA_MATCH_SRC,
      isLayoutTableSrc: IS_LAYOUT_TABLE_SRC,
      verticalTextSrc: HAS_VERTICAL_TEXT_SRC,
      probeSrc: captchaProbeBootstrap.toString(),
    },
  );

  const observations: ApplicabilityObservation[] = [];

  if (absent.temporalMedia) {
    const fact = "No video, audio, track, or embedded frame in audited DOM.";
    for (const checkId of TEMPORAL_MEDIA_CHECK_IDS) {
      observations.push({ checkId, fact, url });
    }
  }
  if (absent.nontemporalMedia) {
    const fact = "No embed or canvas media elements in audited DOM.";
    for (const checkId of NONTEMPORAL_MEDIA_CHECK_IDS) {
      observations.push({ checkId, fact, url });
    }
  }
  if (absent.captcha) {
    observations.push({
      checkId: "captcha-alternative",
      fact: "No CAPTCHA challenge in audited DOM.",
      url,
    });
  }
  if (absent.layoutTable) {
    observations.push({
      checkId: "layout-table-linearization",
      fact: "No layout table without headers in audited DOM.",
      url,
    });
  }

  if (absent.verticalText) {
    observations.push({
      checkId: "vertical-reflow",
      fact: "No text with a vertical reading direction in audited DOM.",
      url,
    });
  }

  return observations;
}

/** Not applicable only when every audited page confirms absence. */
export function aggregateApplicabilityObservations(
  pages: ReadonlyArray<{
    applicabilityObservations?: ApplicabilityObservation[];
  }>,
): ReadonlyMap<CheckId, string> {
  if (pages.length === 0) return new Map();

  const counts = new Map<CheckId, number>();
  const facts = new Map<CheckId, string>();

  for (const page of pages) {
    for (const observation of page.applicabilityObservations ?? []) {
      counts.set(
        observation.checkId,
        (counts.get(observation.checkId) ?? 0) + 1,
      );
      if (!facts.has(observation.checkId)) {
        facts.set(observation.checkId, observation.fact);
      }
    }
  }

  const confirmed = new Map<CheckId, string>();
  for (const [checkId, count] of counts) {
    if (count === pages.length) {
      confirmed.set(checkId, facts.get(checkId) ?? "Criterion does not apply.");
    }
  }
  return confirmed;
}
