import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createMistral } from "@ai-sdk/mistral";
import { createOpenAI } from "@ai-sdk/openai";
import { createGateway, type generateText, type LanguageModel } from "ai";

import type { AiConfig } from "./ai-config";
import type { AiProvider } from "./providers";

export type AiProviderOptions = NonNullable<
  Parameters<typeof generateText>[0]["providerOptions"]
>;

/**
 * Each provider reads only its own entry. OpenAI strict mode is off because it rejects optional fields;
 * results are parsed with zod.
 */
export const AI_PROVIDER_OPTIONS: AiProviderOptions = {
  gateway: { zeroDataRetention: true, disallowPromptTraining: true },
  openai: { strictJsonSchema: false, store: false },
};

export const PROVIDER_BASE_URL = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
  mistral: "https://api.mistral.ai/v1",
} as const satisfies Partial<Record<AiProvider, string>>;

/**
 * Key and base URL are always explicit: the SDKs otherwise read `*_API_KEY` and `*_BASE_URL` from the
 * environment, which could bill the operator or send a customer's key to another host.
 */
function languageModel(
  provider: AiProvider,
  apiKey: string,
  model: string,
): LanguageModel {
  switch (provider) {
    case "gateway":
      return createGateway({ apiKey })(model);
    case "openai":
      return createOpenAI({ apiKey, baseURL: PROVIDER_BASE_URL.openai })(model);
    case "anthropic":
      return createAnthropic({
        apiKey,
        baseURL: PROVIDER_BASE_URL.anthropic,
      })(model);
    case "google":
      return createGoogle({
        apiKey,
        baseURL: PROVIDER_BASE_URL.google,
      })(model);
    case "mistral":
      return createMistral({ apiKey, baseURL: PROVIDER_BASE_URL.mistral })(
        model,
      );
    default: {
      const unknown: never = provider;
      throw new Error(`Unknown AI provider: ${String(unknown)}`);
    }
  }
}

/** `modelId` is what gets recorded: gateway ids already name their vendor, direct ones get it here. */
export function providerAiConfig(
  provider: AiProvider,
  apiKey: string,
  model: string,
): AiConfig {
  return {
    model: languageModel(provider, apiKey, model),
    modelId: provider === "gateway" ? model : `${provider}/${model}`,
  };
}
