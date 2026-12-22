import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { RequirementsFilterBar } from "./requirements-filter-bar";

afterEach(() => {
  cleanup();
});

describe("RequirementsFilterBar", () => {
  it("shows the filters with counts and clears one while keeping the rest", () => {
    render(
      <RequirementsFilterBar
        projectId="p1"
        filters={{ status: "failed", topic: "forms", ai: "available" }}
        topics={[{ value: "forms", label: "Forms", count: 12 }]}
        aiOptions={[{ value: "available", count: 16 }]}
        needOptions={[{ value: "person", count: 40 }]}
      />,
    );

    expect(screen.getByLabelText("Topic")).toHaveValue("forms");
    expect(screen.getByLabelText("AI review")).toHaveDisplayValue(
      "AI can review it (16)",
    );
    expect(screen.getByLabelText("Unable to verify because")).toHaveValue("");
    expect(
      screen.getByRole("link", { name: "Clear filter Forms" }),
    ).toHaveAttribute(
      "href",
      "/projects/p1/requirements?status=failed&ai=available",
    );
    expect(screen.getByRole("link", { name: "Reset" })).toHaveAttribute(
      "href",
      "/projects/p1/requirements?status=failed",
    );
  });
});
