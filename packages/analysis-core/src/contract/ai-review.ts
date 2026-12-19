import type { Confidence } from "./statuses.ts";

/** The check id carried by findings a person confirmed after an AI review. */
export const HUMAN_REVIEW_CHECK_ID = "human-review";

export const AI_REVIEW_FEATURE_ID = "requirement-review/v1";

export const AI_REVIEW_VERDICTS = [
  "looks_ok",
  "looks_wrong",
  "unsure",
] as const;

export type AiReviewVerdict = (typeof AI_REVIEW_VERDICTS)[number];

/**
 * `queued` → `ready` (or `failed`) is the worker's doing; `accepted`,
 * `rejected` and `superseded` are set only by a person (or by a newer review).
 */
export const AI_REVIEW_STATUSES = [
  "queued",
  "ready",
  "failed",
  "accepted",
  "rejected",
  "superseded",
] as const;

export type AiReviewStatus = (typeof AI_REVIEW_STATUSES)[number];

/** One element the model was shown, as captured from the live page. */
export interface ReviewPackItem {
  id: string;
  pageUrl: string;
  selector: string;
  snippet: string;
  /** Short human label, e.g. link “Contact”. */
  label?: string;
  /** What the criterion needs to judge this element (alt text, link text, …). */
  fields: Record<string, string>;
  /** Absolute image URL shown to a vision model; the bytes are never stored. */
  imageUrl?: string;
}

export interface ReviewObservation {
  /** `ReviewPackItem.id` the observation is about. */
  itemId: string;
  ok: boolean;
  note: string;
}

export interface RequirementAiReview {
  id: string;
  projectId: string;
  requirementId: string;
  controlId: string;
  status: AiReviewStatus;
  featureId: string;
  createdAt: string;
  requestedBy?: string;
  /** Queue job that drafts this review; a queued review whose job ended is failed. */
  jobId?: string;
  /** How much of the site the draft covers. */
  coverage?: { pagesVisited: number; pagesFailed: number; truncated: boolean };
  completedAt?: string;
  /** Hash of the extracts: an unchanged page is not sent to the model twice. */
  packHash?: string;
  pack?: ReviewPackItem[];
  /** The model saw images (false when the config cannot take them). */
  imagesSent?: boolean;
  model?: string;
  verdict?: AiReviewVerdict;
  confidence?: Confidence;
  reasoning?: string;
  observations?: ReviewObservation[];
  error?: string;
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
}
