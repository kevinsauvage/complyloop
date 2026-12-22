import "server-only";

import type { AiProvider } from "@/ai/providers";

import { openAead, sealAead, type SealedBox } from "../aead";
import { aiKeysEncryptionKey } from "../env";

export type SealedSecret = SealedBox;

export type SecretBoxFailure =
  "not_configured" | "invalid_key" | "authentication_failed";

export class SecretBoxError extends Error {
  readonly reason: SecretBoxFailure;

  constructor(reason: SecretBoxFailure, message: string) {
    super(message);
    this.name = "SecretBoxError";
    this.reason = reason;
  }
}

const KEY_BYTES = 32;

function encryptionKey(): Buffer {
  const encoded = aiKeysEncryptionKey();
  if (!encoded) {
    throw new SecretBoxError(
      "not_configured",
      "AI_KEYS_ENCRYPTION_KEY is required to store organization AI keys.",
    );
  }
  const key = Buffer.from(encoded, "base64");
  if (key.length !== KEY_BYTES) {
    throw new SecretBoxError(
      "invalid_key",
      "AI_KEYS_ENCRYPTION_KEY must be a base64-encoded 32-byte key.",
    );
  }
  return key;
}

export function isSecretBoxConfigured(): boolean {
  try {
    encryptionKey();
    return true;
  } catch {
    return false;
  }
}

interface SecretOwner {
  orgId: string;
  provider: AiProvider;
}

/** A ciphertext moved to another org, or relabelled as another provider's key, fails to open. */
function ownerAad({ orgId, provider }: SecretOwner): string {
  return `${orgId}:${provider}`;
}

export function sealSecret(
  plaintext: string,
  owner: SecretOwner,
): SealedSecret {
  return sealAead(plaintext, encryptionKey(), ownerAad(owner));
}

/** Rotating AI_KEYS_ENCRYPTION_KEY makes stored keys unreadable: admins re-enter them. */
export function openSecret(row: SealedSecret & SecretOwner): string {
  const key = encryptionKey();
  try {
    return openAead(row, key, ownerAad(row));
  } catch {
    throw new SecretBoxError(
      "authentication_failed",
      "Stored AI key failed authentication (wrong key or copied ciphertext).",
    );
  }
}

export function lastFour(secret: string): string {
  return secret.slice(-4);
}
