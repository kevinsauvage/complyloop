import {
  controlDisplayCodes,
  groupControlsByTheme,
} from "@complyloop/analysis-core/catalog/control-theme";
import type { RequirementAiReview } from "@complyloop/analysis-core/contract/ai-review";
import type { Requirement } from "@complyloop/analysis-core/contract/entities";
import type {
  Control,
  Project,
} from "@complyloop/analysis-core/contract/project-types";

import { RequirementCard } from "./requirement-card";

export function AssessedRequirementList({
  controls,
  requirements,
  openFindingCounts,
  maskedFindingCounts,
  lapsedExceptionControlIds,
  frameworkId,
  canDecide,
  project,
  aiReviewsByControl,
  aiReviewsAvailable,
}: {
  aiReviewsByControl: ReadonlyMap<string, RequirementAiReview>;
  aiReviewsAvailable: boolean;
  controls: Control[];
  requirements: Requirement[];
  openFindingCounts: Map<string, number>;
  maskedFindingCounts: Map<string, number>;
  lapsedExceptionControlIds: ReadonlySet<string>;
  frameworkId: string;
  canDecide: boolean;
  project: Pick<Project, "id" | "runtimeBaseUrl">;
}) {
  const groups = groupControlsByTheme(controls, frameworkId);

  return (
    <div className="flex flex-col gap-8">
      {groups.map((group) => (
        <section
          key={group.id}
          className="flex flex-col gap-3"
          aria-labelledby={`theme-${group.id}`}
        >
          <h3
            id={`theme-${group.id}`}
            className="text-sm font-medium text-muted-foreground"
          >
            {group.label}
          </h3>
          {group.controls.map((control) => {
            const requirement = requirements.find(
              (candidate) => candidate.controlId === control.id,
            );
            if (!requirement) return null;
            const display = controlDisplayCodes(control, frameworkId);
            return (
              <RequirementCard
                key={control.id}
                control={{ ...control, ...display }}
                requirement={requirement}
                openCount={openFindingCounts.get(control.id) ?? 0}
                maskedOpenCount={maskedFindingCounts.get(control.id) ?? 0}
                exceptionLapsed={lapsedExceptionControlIds.has(control.id)}
                canDecide={canDecide}
                project={project}
                aiReview={aiReviewsByControl.get(control.id)}
                aiReviewsAvailable={aiReviewsAvailable}
              />
            );
          })}
        </section>
      ))}
    </div>
  );
}
