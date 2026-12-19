import { z } from "zod";

const base = { id: z.number(), attempt: z.number(), at: z.string() };

export const assessmentJobEventSchema = z.discriminatedUnion("kind", [
  z.object({
    ...base,
    kind: z.literal("stage"),
    detail: z.object({ stage: z.string() }),
  }),
  z.object({
    ...base,
    kind: z.literal("page"),
    detail: z.object({
      route: z.string(),
      index: z.number(),
      total: z.number(),
      state: z.enum(["started", "done", "failed"]),
      checks: z
        .array(
          z.object({
            checkId: z.string(),
            outcome: z.enum(["failed", "review", "passed"]),
            count: z.number(),
          }),
        )
        .optional(),
      skippedProbes: z.number().optional(),
    }),
  }),
  z.object({ ...base, kind: z.literal("site"), detail: z.object({}) }),
  z.object({
    ...base,
    kind: z.literal("done"),
    detail: z.object({ assessmentId: z.string() }),
  }),
]);

export type AssessmentJobEvent = z.infer<typeof assessmentJobEventSchema>;
