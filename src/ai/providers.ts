/** No SDK import: the settings form loads this file in the browser. */
export const AI_PROVIDERS = [
  "gateway",
  "openai",
  "anthropic",
  "google",
  "mistral",
] as const;

export type AiProvider = (typeof AI_PROVIDERS)[number];

interface AiProviderInfo {
  label: string;
  modelExample: string;
  dataNote: string;
}

const CONTRACT_NOTE =
  "Data retention and training follow your own contract with the provider.";

export const AI_PROVIDER_INFO: Record<AiProvider, AiProviderInfo> = {
  gateway: {
    label: "Vercel AI Gateway",
    modelExample: "anthropic/claude-sonnet-5-6",
    dataNote: "Calls request zero data retention and no prompt training.",
  },
  openai: {
    label: "OpenAI",
    modelExample: "gpt-5.5",
    dataNote: `Calls ask OpenAI not to store responses. ${CONTRACT_NOTE}`,
  },
  anthropic: {
    label: "Anthropic",
    modelExample: "claude-sonnet-5-6",
    dataNote: CONTRACT_NOTE,
  },
  google: {
    label: "Google Gemini",
    modelExample: "gemini-3.8-flash",
    dataNote:
      "Use a key from a paid Google project: on the free tier, Google may use your code and page content to improve its products, and people may read it.",
  },
  mistral: {
    label: "Mistral",
    modelExample: "mistral-large-latest",
    dataNote: CONTRACT_NOTE,
  },
};
