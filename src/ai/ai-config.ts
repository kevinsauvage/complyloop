import type { LanguageModel } from "ai";

import type { AiProviderOptions } from "./gateway";

/**
 * Resolved AI configuration for one call, built by the server layer (env
 * reads, decryption, platform fallback). `src/ai` never reads credentials from
 * `process.env` and never imports `@/server/*`.
 */
export interface AiConfig {
  /** Explicit gateway instance from `gatewayModel`. */
  model: LanguageModel;
  /** Model id recorded as provenance and shown in the UI. */
  modelId: string;
  /** Replaces the gateway defaults; only the offline eval sets it, to reach free models. */
  providerOptions?: AiProviderOptions;
}
