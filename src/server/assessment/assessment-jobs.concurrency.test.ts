import fs from "node:fs";

import { sql } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { ASSESSMENT_QUEUE, createJobQueue } from "@complyloop/db/job-queue";
import { closeDrizzle, getDrizzle } from "@complyloop/db/postgres";
import {
  countActiveAssessmentJobs,
  deleteAssessmentJobsForProject,
  findSupersedingAssessmentJob,
  getAssessmentJobStatus,
  nextClaimableAssessmentJobDelayMs,
} from "@complyloop/db/repo/assessment-jobs";
import { listTemporaryExceptionRequirements } from "@complyloop/db/repo/requirements";

import { exceptionHasLapsed } from "@/core/requirements/requirement-human-determination";

import {
  claimNextAssessmentJob,
  completeAssessmentJob,
  failAssessmentJob,
  releaseInFlightAssessmentJobs,
  touchAssessmentJob,
} from "./assessment-job-lease";
import {
  activeAssessmentJobForProject,
  cancelAssessmentJob,
  enqueueAssessmentJob,
  latestWebhookJobRef,
  recentAssessmentJobsForProject,
} from "./assessment-jobs";

/** Opt-in: needs a migrated Postgres (`DATABASE_URL`). Run via `npm run test:db`. */
const enabled = Boolean(process.env.DATABASE_URL?.trim());

const suffix = `${Date.now()}-queue`;
const projectA = `proj-a-${suffix}`;
const projectB = `proj-b-${suffix}`;

async function clearJobs(): Promise<void> {
  const drizzle = await getDrizzle();
  await drizzle.execute(sql`
    DELETE FROM pgboss.job
    WHERE name = ${ASSESSMENT_QUEUE}
      AND data->>'projectId' IN (${projectA}, ${projectB})
  `);
}

async function claimOurs() {
  const job = await claimNextAssessmentJob();
  return job && [projectA, projectB].includes(job.projectId) ? job : null;
}

describe.skipIf(!enabled)("assessment queue on pg-boss", () => {
  afterEach(clearJobs);
  afterAll(async () => {
    await clearJobs();
    await closeDrizzle();
  });

  it("runs at most one job per project under concurrent claims", async () => {
    for (const projectId of [projectA, projectA, projectB]) {
      await enqueueAssessmentJob({
        projectId,
        trigger: "verify_remediation",
        payload: { findingId: "f-1" },
      });
    }

    const claimed = (
      await Promise.all([claimOurs(), claimOurs(), claimOurs()])
    ).filter((job) => job !== null);
    // pg-boss lets racing claims of one project all give its job back; the drain then looks again.
    while (claimed.length < 2) {
      expect(await nextClaimableAssessmentJobDelayMs(await getDrizzle())).toBe(
        0,
      );
      const job = await claimOurs();
      if (job) claimed.push(job);
    }

    expect(claimed.map((job) => job.projectId).sort()).toEqual([
      projectA,
      projectB,
    ]);
    // The second job of project A waits for the first.
    expect(await claimOurs()).toBeNull();
    expect(
      await nextClaimableAssessmentJobDelayMs(await getDrizzle()),
    ).toBeNull();
    const active = await activeAssessmentJobForProject(projectA);
    expect(active?.status).toBe("running");
    for (const job of claimed) await completeAssessmentJob(job);
  });

  it("returns the original job for a repeated idempotency key", async () => {
    const input = {
      projectId: projectA,
      trigger: "webhook" as const,
      idempotencyKey: `delivery-${suffix}`,
      payload: { ref: "sha-1", eventName: "push" as const },
    };
    const first = await enqueueAssessmentJob(input);
    const second = await enqueueAssessmentJob(input);
    expect(second.id).toBe(first.id);
  });

  it("folds a newer push into the queued webhook job", async () => {
    const first = await enqueueAssessmentJob({
      projectId: projectA,
      trigger: "webhook",
      payload: { ref: "sha-1", eventName: "push" },
    });
    const second = await enqueueAssessmentJob({
      projectId: projectA,
      trigger: "webhook",
      payload: { ref: "sha-2", eventName: "push" },
    });
    expect(second.id).toBe(first.id);
    expect(second.payload).toMatchObject({
      ref: "sha-2",
      supersededRefs: ["sha-1"],
    });
  });

  it("does not roll a coalesced job back when a folded delivery is redelivered", async () => {
    const push = (key: string, ref: string) =>
      enqueueAssessmentJob({
        projectId: projectA,
        trigger: "webhook",
        idempotencyKey: `${key}-${suffix}`,
        payload: { ref, eventName: "push" },
      });
    const first = await push("d1", "sha-a");
    await push("d2", "sha-b");
    await push("d3", "sha-c");

    const redelivered = await push("d2", "sha-b");
    expect(redelivered.id).toBe(first.id);
    expect(redelivered.payload.ref).toBe("sha-c");

    const job = await claimOurs();
    expect(job?.id).toBe(first.id);
    if (job) await completeAssessmentJob(job);
    const afterRun = await push("d2", "sha-b");
    expect(afterRun.id).toBe(first.id);
  });

  it("fails a malformed payload instead of scanning it", async () => {
    await createJobQueue(await getDrizzle()).send(
      ASSESSMENT_QUEUE,
      {
        projectId: projectB,
        trigger: "manual",
        payload: ["not", "an", "object"],
      },
      { group: { id: projectB } },
    );
    expect(await claimOurs()).toBeNull();
    const [job] = await recentAssessmentJobsForProject(projectB, 1);
    expect(job?.status).toBe("failed");
    expect(job?.error).toMatch(/Malformed job payload/);
  });

  it("hands a crashed worker's job back for a retry", async () => {
    await enqueueAssessmentJob({ projectId: projectA, trigger: "manual" });
    const job = await claimOurs();
    expect(job?.status).toBe("running");

    expect(await releaseInFlightAssessmentJobs("worker crashed")).toBe(1);
    const retried = await activeAssessmentJobForProject(projectA);
    expect(retried).toMatchObject({
      status: "queued",
      error: "worker crashed",
    });
  });

  it("stops the heartbeat once the job is cancelled", async () => {
    await enqueueAssessmentJob({ projectId: projectA, trigger: "manual" });
    const job = await claimOurs();
    if (!job) throw new Error("no job");
    expect(await touchAssessmentJob(job)).toBe(true);

    const cancelled = await cancelAssessmentJob({
      projectId: projectA,
      jobId: job.id,
    });
    expect(cancelled?.status).toBe("cancelled");
    expect(await touchAssessmentJob(job)).toBe(false);
    expect(
      await cancelAssessmentJob({ projectId: projectB, jobId: job.id }),
    ).toBeNull();
  });

  it("fences out a worker whose job another worker re-claimed", async () => {
    await enqueueAssessmentJob({ projectId: projectA, trigger: "manual" });
    const first = await claimOurs();
    if (!first) throw new Error("no job");
    await releaseInFlightAssessmentJobs("heartbeat lapsed");
    const drizzle = await getDrizzle();
    await drizzle.execute(sql`
      UPDATE pgboss.job SET start_after = now() WHERE id = ${first.id}::uuid
    `);
    const second = await claimOurs();
    expect(second).toMatchObject({ id: first.id, attempts: 2 });

    expect(await touchAssessmentJob(first)).toBe(false);
    expect(
      await getAssessmentJobStatus(drizzle, first.id, first.attempts),
    ).toBeUndefined();
    expect(await getAssessmentJobStatus(drizzle, first.id, 2)).toBe("running");
  });

  const push = (ref: string) =>
    enqueueAssessmentJob({
      projectId: projectA,
      trigger: "webhook",
      payload: { ref, eventName: "push" },
    });

  async function claimNow(id: string) {
    await (
      await getDrizzle()
    ).execute(sql`
      UPDATE pgboss.job SET start_after = now() WHERE id = ${id}::uuid
    `);
    const job = await claimOurs();
    if (!job) throw new Error("no job");
    expect(job.id).toBe(id);
    return job;
  }

  it("supersedes a retried commit once a newer one completed", async () => {
    const drizzle = await getDrizzle();
    const old = await push("sha-1");
    const running = await claimNow(old.id);
    const newer = await push("sha-2");
    expect(newer.id).not.toBe(old.id);
    expect(await failAssessmentJob(running, new Error("flaky"))).toBe("queued");
    await completeAssessmentJob(await claimNow(newer.id));
    expect(await nextClaimableAssessmentJobDelayMs(drizzle)).toBeGreaterThan(0);

    expect(await findSupersedingAssessmentJob(drizzle, projectA, old.id)).toBe(
      newer.id,
    );
    expect(
      await findSupersedingAssessmentJob(drizzle, projectA, newer.id),
    ).toBeUndefined();
  });

  it("keeps a retrying job current when an even newer push folds into it", async () => {
    const drizzle = await getDrizzle();
    const old = await push("sha-1");
    const running = await claimNow(old.id);
    const newer = await push("sha-2");
    await failAssessmentJob(running, new Error("flaky"));
    await completeAssessmentJob(await claimNow(newer.id));

    const folded = await push("sha-3");
    expect(folded).toMatchObject({ id: old.id, payload: { ref: "sha-3" } });
    expect(await latestWebhookJobRef(projectA)).toBe("sha-3");
    expect(
      await findSupersedingAssessmentJob(drizzle, projectA, old.id),
    ).toBeUndefined();
  });

  it("never supersedes a run that reads the branch head itself", async () => {
    const drizzle = await getDrizzle();
    const manual = await enqueueAssessmentJob({
      projectId: projectA,
      trigger: "manual",
    });
    await failAssessmentJob(await claimNow(manual.id), new Error("flaky"));
    const newer = await push("sha-2");
    await completeAssessmentJob(await claimNow(newer.id));
    expect(
      await findSupersedingAssessmentJob(drizzle, projectA, manual.id),
    ).toBeUndefined();
  });

  it("is not superseded by a one-finding re-check", async () => {
    const drizzle = await getDrizzle();
    const old = await push("sha-1");
    await failAssessmentJob(await claimNow(old.id), new Error("flaky"));
    const verify = await enqueueAssessmentJob({
      projectId: projectA,
      trigger: "verify_remediation",
      payload: { findingId: "f-1" },
    });
    await completeAssessmentJob(await claimNow(verify.id));
    expect(
      await findSupersedingAssessmentJob(drizzle, projectA, old.id),
    ).toBeUndefined();
  });

  it("reports a cancelled job as cancelled when its scan then fails", async () => {
    const job = await claimNow((await push("sha-1")).id);
    await cancelAssessmentJob({ projectId: projectA, jobId: job.id });
    expect(await failAssessmentJob(job, new Error("late"))).toBe("cancelled");
  });

  it("folds simultaneous pushes into one job", async () => {
    const jobs = await Promise.all(["s1", "s2", "s3"].map(push));
    expect(new Set(jobs.map((job) => job.id)).size).toBe(1);
  });

  it("gates the scheduled drain on the same work the worker counts", async () => {
    await push("sha-1");
    const gate = fs.readFileSync("scripts/queue-gate.sql", "utf8");
    await (
      await getDrizzle()
    ).transaction(
      async (tx) => {
        const [row] = await tx.execute<Record<string, string>>(sql.raw(gate));
        const lapsed = (await listTemporaryExceptionRequirements(tx)).filter(
          (requirement) =>
            exceptionHasLapsed(requirement.exception, Date.now()),
        );
        const jobs = await countActiveAssessmentJobs(tx);
        expect(jobs).toBeGreaterThan(0);
        expect(Number(Object.values(row ?? {})[0])).toBe(jobs + lapsed.length);
      },
      { isolationLevel: "repeatable read" },
    );
  });

  it("drops a deleted project's jobs", async () => {
    await enqueueAssessmentJob({ projectId: projectB, trigger: "manual" });
    await deleteAssessmentJobsForProject(await getDrizzle(), projectB);
    expect(await recentAssessmentJobsForProject(projectB, 5)).toEqual([]);
  });
});
