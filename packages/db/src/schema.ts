import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";
import { AI_REVIEW_STATUSES } from "@complyloop/analysis-core/contract/ai-review";
import type {
  Alert,
  Assessment,
  Finding,
  Remediation,
  Requirement,
} from "@complyloop/analysis-core/contract/entities";
import type {
  Organization,
  OrgMembership,
  Project,
} from "@complyloop/analysis-core/contract/project-types";
import { ORG_ROLES } from "@complyloop/analysis-core/contract/project-types";
import {
  FINDING_STATUSES,
  REMEDIATION_STATUSES,
  REQUIREMENT_STATUSES,
} from "@complyloop/analysis-core/contract/statuses";

/**
 * `payload` is the source of truth; columns are projections written by the repo mappers only.
 * Evidence is insert-only and has no FKs: rows outlive project disconnect and org deletion.
 */

function sqlIn(column: ReturnType<typeof sql>, values: readonly string[]) {
  const list = values
    .map((value) => `'${value.replaceAll("'", "''")}'`)
    .join(", ");
  return sql`${column} IN (${sql.raw(list)})`;
}

export const organizations = pgTable(
  "organizations",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    payload: jsonb("payload").$type<Organization>().notNull(),
  },
  (table) => [uniqueIndex("organizations_slug_uidx").on(table.slug)],
);

export const memberships = pgTable(
  "memberships",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id"),
    githubLogin: text("github_login").notNull(),
    githubUserId: text("github_user_id"),
    role: text("role").notNull(),
    payload: jsonb("payload").$type<OrgMembership>().notNull(),
  },
  (table) => [
    index("memberships_user_id_idx").on(table.userId),
    index("memberships_github_user_id_unclaimed_idx")
      .on(table.githubUserId)
      .where(sql`${table.userId} IS NULL`),
    uniqueIndex("memberships_org_user_uidx")
      .on(table.orgId, table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
    uniqueIndex("memberships_org_login_uidx").on(
      table.orgId,
      sql`lower(${table.githubLogin})`,
    ),
    check("memberships_role_check", sqlIn(sql`${table.role}`, ORG_ROLES)),
  ],
);

export const projects = pgTable(
  "projects",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    ownerUserId: text("owner_user_id"),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, {
        onDelete: "cascade",
      }),
    payload: jsonb("payload").$type<Project>().notNull(),
  },
  (table) => [
    index("projects_org_id_idx").on(table.orgId),
    index("projects_github_fullname_lower_idx").on(
      sql`lower((${table.payload}->'github'->>'fullName'))`,
    ),
    index("projects_github_repo_id_idx")
      .on(sql`(${table.payload}->'github'->>'repoId')`)
      .where(sql`${table.payload}->'github'->>'repoId' IS NOT NULL`),
    uniqueIndex("projects_org_github_uidx")
      .on(table.orgId, sql`lower((payload->'github'->>'fullName'))`)
      .where(sql`payload->'github'->>'fullName' IS NOT NULL`),
  ],
);

export const requirements = pgTable(
  "requirements",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    controlId: text("control_id").notNull(),
    status: text("status").notNull(),
    payload: jsonb("payload").$type<Requirement>().notNull(),
  },
  (table) => [
    index("requirements_project_status_idx").on(table.projectId, table.status),
    uniqueIndex("requirements_project_control_uidx").on(
      table.projectId,
      table.controlId,
    ),
    check(
      "requirements_status_check",
      sqlIn(sql`${table.status}`, REQUIREMENT_STATUSES),
    ),
  ],
);

export type AssessmentPayload = Assessment;

export const assessments = pgTable(
  "assessments",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "string" }),
    completedAt: timestamp("completed_at", {
      withTimezone: true,
      mode: "string",
    }),
    payload: jsonb("payload").$type<AssessmentPayload>().notNull(),
  },
  (table) => [
    index("assessments_project_completed_at_idx").on(
      table.projectId,
      table.completedAt.desc(),
      table.startedAt.desc(),
    ),
  ],
);

export const findings = pgTable(
  "findings",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    controlId: text("control_id").notNull(),
    assessmentId: text("assessment_id")
      .notNull()
      .references(() => assessments.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    /** `violation` blocks a requirement, `warning` is a review signal. */
    kind: text("kind").notNull(),
    engine: text("engine").notNull(),
    severityRank: integer("severity_rank").notNull(),
    /** Nullable: an unparseable legacy value reads as "unknown", never "long ago". */
    detectedAt: timestamp("detected_at", {
      withTimezone: true,
      mode: "string",
    }),
    payload: jsonb("payload").$type<Finding>().notNull(),
  },
  (table) => [
    index("findings_project_assessment_idx").on(
      table.projectId,
      table.assessmentId,
    ),
    index("findings_project_status_severity_idx").on(
      table.projectId,
      table.status,
      table.severityRank,
      table.id,
    ),
    index("findings_project_control_idx").on(table.projectId, table.controlId),
    index("findings_open_detected_idx")
      .on(table.projectId, table.controlId, table.detectedAt)
      .where(sql`${table.status} = 'open'`),
    index("findings_project_status_kind_idx").on(
      table.projectId,
      table.status,
      table.kind,
    ),
    check(
      "findings_status_check",
      sqlIn(sql`${table.status}`, FINDING_STATUSES),
    ),
    check(
      "findings_kind_check",
      sqlIn(sql`${table.kind}`, ["violation", "warning"]),
    ),
    check(
      "findings_engine_check",
      sqlIn(sql`${table.engine}`, ["ast", "runtime"]),
    ),
  ],
);

export const remediations = pgTable(
  "remediations",
  {
    id: text("id").primaryKey(),
    findingId: text("finding_id")
      .notNull()
      .references(() => findings.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    payload: jsonb("payload").$type<Remediation>().notNull(),
  },
  (table) => [
    index("remediations_finding_id_idx").on(table.findingId),
    check(
      "remediations_status_check",
      sqlIn(sql`${table.status}`, REMEDIATION_STATUSES),
    ),
  ],
);

export const alerts = pgTable(
  "alerts",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    read: boolean("read").notNull().default(false),
    payload: jsonb("payload").$type<Alert>().notNull(),
  },
  (table) => [
    index("alerts_project_id_idx").on(table.projectId),
    index("alerts_project_unread_idx")
      .on(table.projectId)
      .where(sql`${table.read} = false`),
  ],
);

export const requirementAiReviews = pgTable(
  "requirement_ai_reviews",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    requirementId: text("requirement_id").notNull(),
    controlId: text("control_id").notNull(),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    payload: jsonb("payload").$type<RequirementAiReview>().notNull(),
  },
  (table) => [
    index("requirement_ai_reviews_requirement_idx").on(
      table.projectId,
      table.requirementId,
      table.createdAt.desc(),
    ),
    check(
      "requirement_ai_reviews_status_check",
      sqlIn(sql`${table.status}`, AI_REVIEW_STATUSES),
    ),
  ],
);

/** Append-only audit trail — application code must never UPDATE or DELETE. */
export const evidence = pgTable(
  "evidence",
  {
    id: text("id").primaryKey(),
    at: timestamp("at", { withTimezone: true, mode: "string" }).notNull(),
    kind: text("kind").notNull(),
    summary: text("summary").notNull(),
    projectId: text("project_id"),
    controlId: text("control_id"),
    findingId: text("finding_id"),
    assessmentId: text("assessment_id"),
    actor: text("actor"),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
  },
  (table) => [
    index("evidence_at_idx").on(table.at),
    index("evidence_project_at_idx").on(table.projectId, table.at),
    index("evidence_finding_at_idx").on(table.findingId, table.at.desc()),
    index("evidence_project_kind_at_idx").on(
      table.projectId,
      table.kind,
      table.at,
    ),
  ],
);

export const githubTokens = pgTable("github_tokens", {
  userId: text("user_id").primaryKey(),
  v: integer("v").notNull(),
  iv: text("iv").notNull(),
  tag: text("tag").notNull(),
  ciphertext: text("ciphertext").notNull(),
  updatedAt: timestamp("updated_at", {
    withTimezone: true,
    mode: "string",
  }).notNull(),
  refreshToken: text("refresh_token"),
  refreshIv: text("refresh_iv"),
  refreshTag: text("refresh_tag"),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }),
});

export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    key: text("key").primaryKey(),
    windowStartedAt: timestamp("window_started_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
    count: integer("count").notNull(),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      mode: "string",
    }).notNull(),
  },
  (table) => [
    index("rate_limit_buckets_updated_at_idx").on(table.updatedAt),
    check("rate_limit_buckets_count_check", sql`${table.count} >= 0`),
  ],
);

/** Same list as `src/ai/providers.ts`, which this package cannot import. */
export const ORG_AI_PROVIDERS = [
  "gateway",
  "openai",
  "anthropic",
  "google",
  "mistral",
] as const;

/** Sealed with `AI_KEYS_ENCRYPTION_KEY` and the org id as AAD; never plaintext. */
export const orgAiSettings = pgTable(
  "org_ai_settings",
  {
    orgId: text("org_id")
      .primaryKey()
      .references(() => organizations.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    iv: text("iv").notNull(),
    tag: text("tag").notNull(),
    ciphertext: text("ciphertext").notNull(),
    keyLast4: text("key_last4").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      mode: "string",
    })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "org_ai_settings_provider_check",
      sqlIn(sql`${table.provider}`, ORG_AI_PROVIDERS),
    ),
  ],
);

/** Org-level events cannot use the project-scoped evidence stream; the key is never recorded. */
export const orgAiSettingsEvents = pgTable(
  "org_ai_settings_events",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true, mode: "string" }).notNull(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    provider: text("provider").notNull(),
    model: text("model"),
  },
  (table) => [
    index("org_ai_settings_events_org_at_idx").on(table.orgId, table.at.desc()),
    check(
      "org_ai_settings_events_action_check",
      sqlIn(sql`${table.action}`, ["configured", "removed"]),
    ),
    check(
      "org_ai_settings_events_provider_check",
      sqlIn(sql`${table.provider}`, ORG_AI_PROVIDERS),
    ),
  ],
);

export const assessmentJobEvents = pgTable(
  "assessment_job_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    jobId: uuid("job_id").notNull(),
    attempt: integer("attempt").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    at: timestamp("at", { withTimezone: true, mode: "string" })
      .notNull()
      .defaultNow(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    index("assessment_job_events_job_idx").on(table.jobId, table.id),
    index("assessment_job_events_at_idx").on(table.at),
    index("assessment_job_events_project_kind_idx").on(
      table.projectId,
      table.kind,
    ),
  ],
);
