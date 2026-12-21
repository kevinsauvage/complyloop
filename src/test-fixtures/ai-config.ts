import type { AiConfig } from "@/ai/ai-config";

export const TEST_AI_MODEL = "acme/zero-retention-model";

export function testAiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    model: "test-model" as AiConfig["model"],
    modelId: TEST_AI_MODEL,
    ...overrides,
  };
}
