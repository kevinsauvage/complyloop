import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";
import type { Control } from "@complyloop/analysis-core/contract/project-types";

import { StatefulActionForm } from "@/components/forms/stateful-action-form";
import { FormattedDateTime } from "@/components/primitives/formatted-datetime";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  decideRequirementReviewAction,
  requestRequirementReviewAction,
} from "@/server/actions/requirement-reviews";

import { ReviewFinishedToast, ReviewProgress } from "./review-progress";

const VERDICT_LABEL = {
  looks_ok: "Looks fine",
  looks_wrong: "Looks wrong",
  unsure: "Unsure",
} as const;

const ACCEPT_COPY = {
  looks_ok: {
    submit: "Accept: mark passed",
    hint: "Records a human pass in your name. Say what you checked yourself.",
  },
  looks_wrong: {
    submit: "Accept: raise a finding",
    hint: "Creates a finding and fails the requirement. Say what you confirmed yourself.",
  },
} as const;

function DecisionForm({
  review,
  decision,
  submitLabel,
  hint,
}: {
  review: RequirementAiReview;
  decision: "accept" | "reject";
  submitLabel: string;
  hint: string;
}) {
  const noteId = `review-${decision}-${review.id}`;
  return (
    <StatefulActionForm
      action={decideRequirementReviewAction.bind(null, review.id)}
      submitLabel={submitLabel}
      pendingLabel="Saving…"
      variant={decision === "accept" ? "default" : "outline"}
      size="sm"
      className="flex flex-col gap-2"
      refreshOnSuccess
    >
      <input type="hidden" name="decision" value={decision} />
      <Label htmlFor={noteId}>
        {decision === "accept"
          ? "Your note for accepting (required)"
          : "Your note for rejecting (required)"}
      </Label>
      <Textarea
        id={noteId}
        name="note"
        required
        rows={2}
        aria-describedby={`${noteId}-hint`}
        className="max-w-md"
      />
      <p id={`${noteId}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
    </StatefulActionForm>
  );
}

interface RequirementAiReviewPanelProps {
  control: Control;
  requirementId: string;
  review: RequirementAiReview | undefined;
  canDecide: boolean;
  available: boolean;
  hasLiveSite: boolean;
}

export function RequirementAiReviewPanel(props: RequirementAiReviewPanelProps) {
  return (
    <>
      <ReviewFinishedToast
        code={props.control.code}
        status={props.review?.status}
      />
      <ReviewPanelBody {...props} />
    </>
  );
}

function ReviewPanelBody({
  control,
  requirementId,
  review,
  canDecide,
  available,
  hasLiveSite,
}: RequirementAiReviewPanelProps) {
  const canDraft = canDecide && available && hasLiveSite;
  const draftForm = (label: string) => (
    <StatefulActionForm
      action={requestRequirementReviewAction.bind(null, requirementId)}
      submitLabel={label}
      pendingLabel="Queuing…"
      variant="outline"
      size="sm"
      refreshOnSuccess
    />
  );

  if (!review || review.status === "superseded") {
    if (!canDecide) return null;
    if (!canDraft) {
      return (
        <p className="text-xs text-muted-foreground">
          {!available
            ? "AI drafts need your organization's own AI key (Organization → AI)."
            : "AI drafts need a live site URL in Settings."}
        </p>
      );
    }
    return draftForm("Draft AI review");
  }

  if (review.status === "queued") {
    return (
      <ReviewProgress
        code={control.code}
        createdAt={review.createdAt}
        restart={canDraft ? draftForm("Restart the draft") : null}
      />
    );
  }

  if (review.status === "failed") {
    return (
      <div className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm">
        <p className="font-medium text-foreground">
          The AI review did not complete
        </p>
        <p className="text-muted-foreground">{review.error}</p>
        {canDraft ? draftForm("Try again") : null}
      </div>
    );
  }

  const verdict = review.verdict ?? "unsure";
  const decided = review.status === "accepted" || review.status === "rejected";
  const observations = review.observations ?? [];
  const packById = new Map((review.pack ?? []).map((item) => [item.id, item]));

  return (
    <section
      aria-label={`AI review of ${control.code}`}
      className="flex flex-col gap-2 rounded-md border border-border p-3"
    >
      <h4 className="text-sm font-medium text-foreground">
        AI draft: {VERDICT_LABEL[verdict]}
        <span className="ml-2 text-xs font-normal text-muted-foreground">
          {review.confidence} confidence · {review.model} ·{" "}
          {review.completedAt ? (
            <FormattedDateTime iso={review.completedAt} />
          ) : null}
        </span>
      </h4>
      <p className="text-sm text-muted-foreground">{review.reasoning}</p>
      {!review.imagesSent && (review.pack ?? []).some((i) => i.imageUrl) ? (
        <p className="text-xs text-muted-foreground">
          The model did not see the images, only their text.
        </p>
      ) : null}
      {review.coverage ? (
        <p className="text-xs text-muted-foreground">
          Judged {review.pack?.length ?? 0} elements on{" "}
          {review.coverage.pagesVisited} page
          {review.coverage.pagesVisited === 1 ? "" : "s"}
          {review.coverage.pagesFailed > 0
            ? `; ${review.coverage.pagesFailed} could not be loaded`
            : ""}
          {review.coverage.truncated ? "; more elements were left out" : ""}.
        </p>
      ) : null}
      {observations.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            What the model saw ({observations.length})
          </summary>
          <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">
            {observations.map((observation, index) => {
              const item = packById.get(observation.itemId);
              return (
                <li key={`${observation.itemId}-${index}`}>
                  {observation.ok ? "OK" : "Problem"}:{" "}
                  <code>{item?.selector ?? observation.itemId}</code> on{" "}
                  {item?.pageUrl.replace(/\?.*$/, "") ?? "the page"}:{" "}
                  {observation.note}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
      <p className="text-xs text-muted-foreground">
        A draft, not a result: it changes nothing until you decide.
      </p>
      {decided ? (
        <p className="text-xs text-muted-foreground">
          {review.status === "accepted" ? "Accepted" : "Rejected"} by{" "}
          {review.decidedBy ?? "a member"}: {review.decisionNote}
        </p>
      ) : canDecide ? (
        <div className="flex flex-col gap-3">
          {verdict !== "unsure" ? (
            <DecisionForm
              review={review}
              decision="accept"
              submitLabel={ACCEPT_COPY[verdict].submit}
              hint={ACCEPT_COPY[verdict].hint}
            />
          ) : null}
          <DecisionForm
            review={review}
            decision="reject"
            submitLabel="Reject draft"
            hint="Dismisses this draft; the requirement is left as it is."
          />
        </div>
      ) : null}
      {decided && canDraft ? draftForm("Draft a new review") : null}
    </section>
  );
}
