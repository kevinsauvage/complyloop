import { after } from "next/server";
import { z } from "zod";

import { scheduleAssessmentDrain } from "@/server/assessment/assessment-scheduler";
import {
  handleGitHubWebhookEvent,
  isWebhookConfigured,
  verifyGitHubSignature,
} from "@/server/github/webhook";
import { reportError } from "@/server/observability";

const githubWebhookHeadersSchema = z.object({
  deliveryId: z
    .string()
    .trim()
    .min(1, { error: "x-github-delivery header is required." }),
  eventName: z.string(),
});

const githubWebhookPayloadSchema = z.record(z.string(), z.unknown());

const MAX_WEBHOOK_BODY_BYTES = 5 * 1024 * 1024;

function payloadTooLarge(): Response {
  return Response.json(
    { error: "Webhook payload exceeds the 5 MB size limit." },
    { status: 413 },
  );
}

/** `request.text()` would buffer a chunked body unbounded before signature verification. */
async function readBoundedBody(request: Request): Promise<string | null> {
  const body = request.body;
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_WEBHOOK_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(request: Request): Promise<Response> {
  if (!isWebhookConfigured()) {
    return Response.json(
      { error: "GITHUB_WEBHOOK_SECRET is not configured." },
      { status: 503 },
    );
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > MAX_WEBHOOK_BODY_BYTES) {
    return payloadTooLarge();
  }

  const rawBody = await readBoundedBody(request);
  if (rawBody === null) return payloadTooLarge();
  const signature = request.headers.get("x-hub-signature-256");
  if (!(await verifyGitHubSignature(rawBody, signature))) {
    return Response.json({ error: "Invalid signature." }, { status: 401 });
  }

  const headers = githubWebhookHeadersSchema.safeParse({
    deliveryId: request.headers.get("x-github-delivery") ?? "",
    eventName: request.headers.get("x-github-event") ?? "",
  });
  if (!headers.success) {
    return Response.json(
      { error: "x-github-delivery header is required." },
      { status: 400 },
    );
  }
  const { deliveryId, eventName } = headers.data;
  let payload: unknown;
  try {
    payload = githubWebhookPayloadSchema.parse(JSON.parse(rawBody));
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  let result: Awaited<ReturnType<typeof handleGitHubWebhookEvent>>;
  try {
    result = await handleGitHubWebhookEvent(eventName, payload, deliveryId);
  } catch (error) {
    // GitHub does not redeliver a failed delivery on its own; this log is the only trace.
    reportError(error, {
      code: "github_webhook_queue_failed",
      deliveryId,
      eventName,
    });
    return Response.json(
      {
        error:
          "Could not queue the webhook assessment. Redeliver it from the GitHub App settings.",
        deliveryId,
      },
      { status: 503 },
    );
  }
  // Each handled delivery schedules a drain; the executor's 15-minute schedule is the backstop.
  if (result.handled) {
    after(() => scheduleAssessmentDrain());
  }
  return Response.json(
    { ...result, deliveryId },
    { status: result.handled ? 200 : 202 },
  );
}
