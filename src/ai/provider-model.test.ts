import { generateText, Output } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AI_PROVIDER_OPTIONS, providerAiConfig } from "./provider-model";
import type { AiProvider } from "./providers";
import { remediationSchema } from "./remediation";
import { modelAcceptsImages } from "./requirement-review";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function requestFor(provider: AiProvider, model: string) {
  const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
  await generateText({
    model: providerAiConfig(provider, "customer-key", model).model,
    providerOptions: AI_PROVIDER_OPTIONS,
    output: Output.object({ schema: remediationSchema }),
    prompt: "hi",
    maxRetries: 0,
  }).catch(() => undefined);
  const [input, init] = fetchMock.mock.calls[0] ?? [];
  return {
    url: String(input),
    headers: new Headers(init?.headers),
    body: String(init?.body),
  };
}

describe("providerAiConfig", () => {
  it.each([
    [
      "gateway",
      "openai/gpt-5.5",
      "https://ai-gateway.vercel.sh/",
      "authorization",
    ],
    ["openai", "gpt-5.5", "https://api.openai.com/", "authorization"],
    [
      "anthropic",
      "claude-sonnet-5-6",
      "https://api.anthropic.com/",
      "x-api-key",
    ],
    [
      "google",
      "gemini-3.8-flash",
      "https://generativelanguage.googleapis.com/",
      "x-goog-api-key",
    ],
    [
      "mistral",
      "mistral-large-latest",
      "https://api.mistral.ai/",
      "authorization",
    ],
  ] as const)(
    "sends the %s key and schema only to that provider",
    async (provider, model, host, header) => {
      vi.stubEnv("OPENAI_BASE_URL", "https://elsewhere.example");
      vi.stubEnv("ANTHROPIC_BASE_URL", "https://elsewhere.example");

      const request = await requestFor(provider, model);

      expect(request.url.startsWith(host)).toBe(true);
      expect(request.url).not.toContain("customer-key");
      expect(request.headers.get(header)).toContain("customer-key");
      expect(
        request.url + request.body + [...request.headers.values()].join(),
      ).toContain(model);
      expect(request.body).toContain("proposedSnippet");
    },
  );

  it("asks OpenAI not to store the response", async () => {
    const request = await requestFor("openai", "gpt-5.5");
    expect(JSON.parse(request.body)).toMatchObject({
      store: false,
      text: { format: { strict: false } },
    });
  });

  it.each([
    ["openai", "gpt-5.5", true],
    ["anthropic", "claude-sonnet-5-6", true],
    ["google", "gemini-3.8-flash", true],
    ["mistral", "mistral-large-latest", true],
    ["mistral", "voxtral-small-latest", false],
  ] as const)("knows whether %s %s reads images", (provider, model, images) => {
    const { modelId } = providerAiConfig(provider, "k", model);
    expect(modelAcceptsImages(modelId)).toBe(images);
  });
});
