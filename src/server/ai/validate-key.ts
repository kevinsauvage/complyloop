import "server-only";

import { generateText } from "ai";

import {
  AI_PROVIDER_OPTIONS,
  PROVIDER_BASE_URL,
  providerAiConfig,
} from "@/ai/provider-model";
import { AI_PROVIDER_INFO, type AiProvider } from "@/ai/providers";

import { reportWarning } from "../observability";

export type AiKeyValidationCode =
  /** `busy`: the key and model are valid, but the provider is not answering calls right now. */
  | "ok"
  | "busy"
  | "auth_failed"
  | "model_unavailable"
  | "quota"
  | "network"
  | "unknown";

const VALIDATION_TIMEOUT_MS = 15_000;
const LOOKUP_TIMEOUT_MS = 10_000;
/** Proves auth + model, cheap enough to run on save. OpenAI refuses an output limit under 16. */
const VALIDATION_PROMPT = "Reply with the single word OK.";
const VALIDATION_MAX_OUTPUT_TOKENS = 16;

const NETWORK_PATTERN =
  /fetch failed|network|ENOTFOUND|ECONN|ETIMEDOUT|timed out|timeout|aborted|socket/i;

/** Google answers a bad key, Mistral a bad model and Anthropic an empty balance with a plain 400. */
const BODY_CODES: readonly [RegExp, AiKeyValidationCode][] = [
  [/API_KEY_INVALID/, "auth_failed"],
  [/model_not_found|invalid_model/, "model_unavailable"],
  [/insufficient_quota|credit balance/i, "quota"],
];

/** Duck-typed on the SDK's error names and status, not its error classes. */
export function classifyAiKeyFailure(error: unknown): AiKeyValidationCode {
  if (!(error instanceof Error)) return "unknown";
  const status =
    "statusCode" in error && typeof error.statusCode === "number"
      ? error.statusCode
      : undefined;
  const body =
    "responseBody" in error && typeof error.responseBody === "string"
      ? error.responseBody
      : "";
  const bodyCode = BODY_CODES.find(([pattern]) => pattern.test(body))?.[1];
  if (bodyCode) return bodyCode;
  if (status === 402 || status === 429) return "quota";
  if (
    error.name === "GatewayAuthenticationError" ||
    error.name === "GatewayForbiddenError" ||
    status === 401 ||
    status === 403
  ) {
    return "auth_failed";
  }
  if (
    error.name === "GatewayModelNotFoundError" ||
    error.name === "NoSuchModelError" ||
    status === 404
  ) {
    return "model_unavailable";
  }
  if (
    (status !== undefined && status >= 500) ||
    error.name === "TypeError" ||
    NETWORK_PATTERN.test(error.message)
  ) {
    return "network";
  }
  return "unknown";
}

function lookupHeaders(
  provider: keyof typeof PROVIDER_BASE_URL,
  apiKey: string,
): Record<string, string> {
  switch (provider) {
    case "google":
      return { "x-goog-api-key": apiKey };
    case "anthropic":
      return { "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
    case "openai":
    case "mistral":
      return { authorization: `Bearer ${apiKey}` };
  }
}

/** Reading a model's details needs a valid key but no capacity, so it works while the model is overloaded. */
async function modelLookupSucceeds(
  provider: AiProvider,
  apiKey: string,
  model: string,
): Promise<boolean> {
  if (provider === "gateway") return false;
  try {
    const response = await fetch(
      `${PROVIDER_BASE_URL[provider]}/models/${encodeURIComponent(model)}`,
      {
        headers: lookupHeaders(provider, apiKey),
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

/** Never logs the key or echoes provider error text (it can quote the request). */
export async function validateAiKey(
  provider: AiProvider,
  apiKey: string,
  model: string,
): Promise<AiKeyValidationCode> {
  try {
    await generateText({
      model: providerAiConfig(provider, apiKey, model).model,
      providerOptions: AI_PROVIDER_OPTIONS,
      prompt: VALIDATION_PROMPT,
      maxOutputTokens: VALIDATION_MAX_OUTPUT_TOKENS,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(VALIDATION_TIMEOUT_MS),
    });
    return "ok";
  } catch (error) {
    const failure = classifyAiKeyFailure(error);
    const code =
      failure === "network" &&
      (await modelLookupSucceeds(provider, apiKey, model))
        ? "busy"
        : failure;
    reportWarning("AI key check failed", {
      code: `ai_key_${code}`,
      detail: {
        provider,
        name: error instanceof Error ? error.name : "unknown",
        status:
          error instanceof Error && "statusCode" in error
            ? String(error.statusCode)
            : "none",
      },
    });
    return code;
  }
}

export function aiKeyValidationMessage(
  code: AiKeyValidationCode,
  provider: AiProvider,
): string {
  const { label, modelExample } = AI_PROVIDER_INFO[provider];
  switch (code) {
    case "ok":
      return "Key validated.";
    case "busy":
      return `${label} accepted this key but is overloaded right now, so AI drafts may fail for a while.`;
    case "auth_failed":
      return `${label} rejected this key. Check that it is active and was created for ${label}.`;
    case "model_unavailable":
      return `That model is not available with this ${label} key. Check the model id (for example ${modelExample}).`;
    case "quota":
      return `${label} refused the call: the account is out of credit or over its rate limit. Check its billing and limits, then try again.`;
    case "network":
      return `${label} did not answer the key check. Try again in a moment.`;
    case "unknown":
      return `${label} could not validate this key. Check the key and model, then try again.`;
  }
}
