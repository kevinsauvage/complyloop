import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  isSecretBoxConfigured,
  lastFour,
  openSecret,
  sealSecret,
  SecretBoxError,
} from "./secret-box";

const KEY_A = randomBytes(32).toString("base64");
const KEY_B = randomBytes(32).toString("base64");
const OWNER = { orgId: "org-1", provider: "openai" } as const;

function stubKey(key = ""): void {
  vi.stubEnv("AI_KEYS_ENCRYPTION_KEY", key);
}

beforeEach(() => {
  stubKey(KEY_A);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("secret box", () => {
  it("round-trips a secret for its org and provider", () => {
    const sealed = sealSecret("sk-ant-test", OWNER);
    expect(sealed.ciphertext).not.toContain("sk-ant-test");
    expect(openSecret({ ...sealed, ...OWNER })).toBe("sk-ant-test");
  });

  it("fails authentication when the ciphertext is copied to another org", () => {
    const sealed = sealSecret("sk-ant-test", OWNER);
    expect(() => openSecret({ ...sealed, ...OWNER, orgId: "org-2" })).toThrow(
      SecretBoxError,
    );
    expect(() =>
      openSecret({ ...sealed, ...OWNER, provider: "anthropic" }),
    ).toThrow(SecretBoxError);
  });

  it("refuses a truncated authentication tag", () => {
    const sealed = sealSecret("sk-ant-test", OWNER);
    const tag = Buffer.from(sealed.tag, "base64").subarray(0, 4);
    expect(() =>
      openSecret({ ...sealed, ...OWNER, tag: tag.toString("base64") }),
    ).toThrow(SecretBoxError);
  });

  it("cannot open a row after the encryption key is rotated", () => {
    const sealed = sealSecret("sk-ant-test", OWNER);
    stubKey(KEY_B);
    expect(() => openSecret({ ...sealed, ...OWNER })).toThrow(/authentication/);
  });

  it("reports an unconfigured deployment instead of throwing at import", () => {
    stubKey();
    expect(isSecretBoxConfigured()).toBe(false);
    expect(() => sealSecret("x", OWNER)).toThrow(
      /AI_KEYS_ENCRYPTION_KEY is required/,
    );
  });

  it("rejects a key that is not 32 base64 bytes", () => {
    stubKey(Buffer.from("short").toString("base64"));
    expect(isSecretBoxConfigured()).toBe(false);
    expect(() => sealSecret("x", OWNER)).toThrow(/32-byte key/);
  });

  it("exposes only the last four characters for display", () => {
    expect(lastFour("sk-ant-abcdef1234")).toBe("1234");
  });
});
