import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Requirement } from "@complyloop/analysis-core/contract/entities";
import type { Control } from "@complyloop/analysis-core/contract/project-types";

import { TooltipProvider } from "@/components/ui/tooltip";

import { RequirementCard } from "./requirement-card";

vi.mock("@/server/actions/requirements", () => ({
  clearRequirementExceptionAction: vi.fn(),
  clearRequirementHumanPassAction: vi.fn(),
  markRequirementExceptionAction: vi.fn(),
  markRequirementPassedAction: vi.fn(),
}));

vi.mock("@/server/actions/requirement-reviews", () => ({
  decideRequirementReviewAction: vi.fn(),
  requestRequirementReviewAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
});

function renderCard(props: ComponentProps<typeof RequirementCard>) {
  return render(
    <TooltipProvider>
      <RequirementCard {...props} />
    </TooltipProvider>,
  );
}

const control: Control = {
  id: "ctl-img-alt",
  frameworkId: "fw-rgaa",
  code: "1.1",
  secondaryCode: "RGAA-1.1",
  title: "Images have a text alternative",
  description: "Every image must have alt text.",
  checkId: "img-alt",
};

function requirement(overrides: Partial<Requirement> = {}): Requirement {
  return {
    id: "req-1",
    projectId: "p1",
    controlId: control.id,
    status: "failed",
    determination: "automated",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("RequirementCard", () => {
  it("shows how many official tests the checks cover, with a not-a-full-audit hint", () => {
    renderCard({
      control,
      requirement: requirement(),
      openCount: 0,
      maskedOpenCount: 0,
      exceptionLapsed: false,
      canDecide: false,
      aiReviewsAvailable: false,
      project: { id: "p1", runtimeBaseUrl: undefined },
    });
    expect(screen.getByText("Checks 8 of 8 official tests")).toBeTruthy();
    expect(screen.getByText(/Not a full audit/)).toBeTruthy();
  });

  it("omits the test count for a non-RGAA control", () => {
    renderCard({
      control: { ...control, secondaryCode: "WCAG 1.1.1" },
      requirement: requirement(),
      openCount: 0,
      maskedOpenCount: 0,
      exceptionLapsed: false,
      canDecide: false,
      aiReviewsAvailable: false,
      project: { id: "p1", runtimeBaseUrl: undefined },
    });
    expect(screen.queryByText(/official tests/)).toBeNull();
  });

  it("links open findings to the findings list filtered by control", () => {
    renderCard({
      control,
      requirement: requirement(),
      openCount: 3,
      maskedOpenCount: 0,
      exceptionLapsed: false,
      canDecide: false,
      aiReviewsAvailable: false,
      project: { id: "p1", runtimeBaseUrl: undefined },
    });

    const openFindings = screen.getByRole("link", { name: "3 open findings" });
    expect(openFindings).toHaveAttribute(
      "href",
      "/projects/p1/findings?control=ctl-img-alt",
    );
  });

  it("does not link when there are zero open findings", () => {
    renderCard({
      control,
      requirement: requirement({ status: "passed" }),
      openCount: 0,
      maskedOpenCount: 0,
      exceptionLapsed: false,
      canDecide: false,
      aiReviewsAvailable: false,
      project: { id: "p1", runtimeBaseUrl: undefined },
    });

    expect(screen.queryByRole("link", { name: /open finding/i })).toBeNull();
    expect(screen.getByText(/no open findings/i)).toBeInTheDocument();
  });

  it("shows See findings as the primary action for failed requirements", () => {
    renderCard({
      control,
      requirement: requirement(),
      openCount: 2,
      maskedOpenCount: 0,
      exceptionLapsed: false,
      canDecide: false,
      aiReviewsAvailable: false,
      project: { id: "p1", runtimeBaseUrl: undefined },
    });

    const seeFindings = screen.getByRole("link", { name: /See findings/ });
    expect(seeFindings).toHaveAttribute(
      "href",
      "/projects/p1/findings?control=ctl-img-alt",
    );
  });

  it("tells reviewers that pertinence still needs a human", () => {
    renderCard({
      control: {
        id: "ctl-img-alt-relevant",
        frameworkId: "fw-rgaa",
        code: "RGAA 1.3",
        secondaryCode: "WCAG 1.1.1",
        title: "Image text alternatives are pertinent",
        description:
          "Each informative image's text alternative describes its purpose.",
        checkId: null,
      },
      requirement: requirement({
        controlId: "ctl-img-alt-relevant",
        status: "unable_to_verify",
      }),
      openCount: 0,
      maskedOpenCount: 0,
      exceptionLapsed: false,
      canDecide: false,
      aiReviewsAvailable: false,
      project: { id: "p1", runtimeBaseUrl: undefined },
    });

    expect(
      screen.getByText("Presence checked; pertinence needs a human."),
    ).toBeInTheDocument();
  });
});
