import type { LanguageModel } from "ai";

import type { AiProviderOptions } from "./gateway";

/** Built by the server layer: `src/ai` never reads credentials from `process.env` or imports `@/server/*`. */
export interface AiConfig {
  model: LanguageModel;
  modelId: string;
  /** Replaces the gateway defaults; only the offline eval sets it, to reach free models. */
  providerOptions?: AiProviderOptions;
}
