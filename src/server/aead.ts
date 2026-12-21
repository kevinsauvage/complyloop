import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Shared by GitHub tokens and org AI keys so IV/tag handling cannot drift. */
export interface SealedBox {
  iv: string;
  tag: string;
  ciphertext: string;
}

const IV_BYTES = 12;
/** Full 128-bit GCM tag: Node otherwise accepts a truncated tag on decrypt. */
const TAG_BYTES = 16;

/**
 * A box copied onto another row opens only with the same AAD. Undefined AAD differs from an empty one:
 * rows sealed without AAD must keep passing nothing.
 */
export function sealAead(
  plaintext: string,
  key: Buffer,
  aad?: string,
): SealedBox {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_BYTES,
  });
  if (aad !== undefined) cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function openAead(box: SealedBox, key: Buffer, aad?: string): string {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(box.iv, "base64"),
    { authTagLength: TAG_BYTES },
  );
  if (aad !== undefined) decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(box.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(box.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
