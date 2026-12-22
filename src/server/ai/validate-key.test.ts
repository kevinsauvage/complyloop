import { generateText } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AI_PROVIDER_OPTIONS } from "@/ai/provider-model";

import {
  aiKeyValidationMessage,
  classifyAiKeyFailure,
  validateAiKey,
} from "./validate-key";

vi.mock("ai", () => ({
  generateText: vi.fn(),
  createGateway: vi.fn(() => () => ({ provider: "gateway", modelId: "m" })),
}));

const generate = vi.mocked(generateText);

afterEach(() => {
  generate.mockReset();
  vi.unstubAllGlobals();
});

function named(name: string, statusCode?: number): Error {
  const error = new Error(name);
  error.name = name;
  return statusCode === undefined
    ? error
    : Object.assign(error, { statusCode });
}

describe("validateAiKey", () => {
  it("accepts a key whose probe answers, with zero-retention routing", async () => {
    generate.mockResolvedValue({ text: "OK" } as never);
    await expect(
      validateAiKey("gateway", "vck_x", "openai/gpt-5"),
    ).resolves.toBe("ok");
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({ providerOptions: AI_PROVIDER_OPTIONS }),
    );
  });

  it("classifies the probe failure", async () => {
    generate.mockRejectedValueOnce(named("GatewayAuthenticationError"));
    await expect(validateAiKey("gateway", "vck_x", "m")).resolves.toBe(
      "auth_failed",
    );

    generate.mockRejectedValueOnce(named("GatewayModelNotFoundError"));
    await expect(validateAiKey("gateway", "vck_x", "m")).resolves.toBe(
      "model_unavailable",
    );

    generate.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(validateAiKey("gateway", "vck_x", "m")).resolves.toBe(
      "network",
    );
  });

  it.each([
    [
      "google",
      "https://generativelanguage.googleapis.com/v1beta/models/m",
      { "x-goog-api-key": "k" },
    ],
    [
      "anthropic",
      "https://api.anthropic.com/v1/models/m",
      { "x-api-key": "k", "anthropic-version": "2023-06-01" },
    ],
    [
      "openai",
      "https://api.openai.com/v1/models/m",
      { authorization: "Bearer k" },
    ],
    [
      "mistral",
      "https://api.mistral.ai/v1/models/m",
      { authorization: "Bearer k" },
    ],
  ] as const)(
    "accepts a valid %s key while the model is overloaded",
    async (provider, url, headers) => {
      const lookup = vi.fn(async () => new Response("{}"));
      vi.stubGlobal("fetch", lookup);
      generate.mockRejectedValueOnce(named("AI_APICallError", 503));
      await expect(validateAiKey(provider, "k", "m")).resolves.toBe("busy");
      expect(lookup).toHaveBeenCalledExactlyOnceWith(
        url,
        expect.objectContaining({ headers, redirect: "error" }),
      );
    },
  );

  it("does not accept an overloaded provider's key when the lookup fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 400 })),
    );
    generate.mockRejectedValueOnce(named("AI_APICallError", 503));
    await expect(validateAiKey("google", "k", "m")).resolves.toBe("network");
  });

  it("never looks up a key the provider rejected", async () => {
    const lookup = vi.fn();
    vi.stubGlobal("fetch", lookup);
    generate.mockRejectedValueOnce(named("AI_APICallError", 401));
    await expect(validateAiKey("google", "k", "m")).resolves.toBe(
      "auth_failed",
    );
    expect(lookup).not.toHaveBeenCalled();
  });

  it("gives a distinct message per failure code", () => {
    const messages = new Set(
      (
        [
          "ok",
          "busy",
          "auth_failed",
          "model_unavailable",
          "quota",
          "network",
          "unknown",
        ] as const
      ).map((code) => aiKeyValidationMessage(code, "openai")),
    );
    expect(messages.size).toBe(7);
  });
});

describe("classifyAiKeyFailure", () => {
  it("classifies authentication and forbidden failures", () => {
    expect(classifyAiKeyFailure(named("GatewayForbiddenError"))).toBe(
      "auth_failed",
    );
    expect(classifyAiKeyFailure(named("APICallError", 401))).toBe(
      "auth_failed",
    );
    expect(classifyAiKeyFailure(named("APICallError", 403))).toBe(
      "auth_failed",
    );
  });

  it("classifies missing models", () => {
    expect(classifyAiKeyFailure(named("NoSuchModelError"))).toBe(
      "model_unavailable",
    );
    expect(classifyAiKeyFailure(named("APICallError", 404))).toBe(
      "model_unavailable",
    );
  });

  it.each([
    [
      "a bad Google key",
      400,
      '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}',
      "auth_failed",
    ],
    [
      "a bad Mistral model",
      400,
      '{"type":"invalid_model"}',
      "model_unavailable",
    ],
    ["an empty OpenAI account", 429, '{"code":"insufficient_quota"}', "quota"],
    [
      "an empty Anthropic balance",
      400,
      "Your credit balance is too low",
      "quota",
    ],
    ["a rate limit", 429, "", "quota"],
    ["a provider outage", 503, "", "network"],
  ])("classifies %s", (_name, statusCode, responseBody, expected) => {
    const error = Object.assign(named("AI_APICallError", statusCode), {
      responseBody,
    });
    expect(classifyAiKeyFailure(error)).toBe(expected);
  });

  it("classifies network failures and leaves the rest unknown", () => {
    expect(classifyAiKeyFailure(new Error("ECONNREFUSED"))).toBe("network");
    expect(classifyAiKeyFailure(named("APICallError", 400))).toBe("unknown");
    expect(classifyAiKeyFailure("offline")).toBe("unknown");
  });
});
