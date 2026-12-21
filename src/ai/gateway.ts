import { createGateway, type generateText, type LanguageModel } from "ai";

export type AiProviderOptions = NonNullable<
  Parameters<typeof generateText>[0]["providerOptions"]
>;

/**
 * Zero data retention and no training on every call. Strict mode off: OpenAI rejects optional fields;
 * results are parsed with zod.
 */
export const GATEWAY_PROVIDER_OPTIONS: AiProviderOptions = {
  gateway: { zeroDataRetention: true, disallowPromptTraining: true },
  openai: { strictJsonSchema: false },
};

/** A bare `provider/model` string would resolve the deployment's OIDC token and bill the operator. */
export function gatewayModel(apiKey: string, modelId: string): LanguageModel {
  return createGateway({ apiKey })(modelId);
}
