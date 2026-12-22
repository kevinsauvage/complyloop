import type { AiProvider } from "@/ai/providers";

export type AiStatusReason = "not_configured" | "encryption_unavailable";

/** Never includes key material, only the last four characters. */
export interface AiStatus {
  available: boolean;
  reason: AiStatusReason | null;
  source: "org" | "platform" | null;
  provider: AiProvider | null;
  model: string | null;
  keyLast4: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  encryptionConfigured: boolean;
}

export function aiUnavailableCopy(reason: AiStatusReason | null): string {
  switch (reason) {
    case "encryption_unavailable":
      return "This deployment can't read organization AI keys. Contact the operator to configure AI encryption.";
    case "not_configured":
      return "AI isn't enabled for this organization. An admin can configure it under Organization → AI.";
    case null:
      return "AI isn't enabled for this organization.";
  }
}
