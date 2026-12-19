import { expect, test } from "@playwright/test";

import { projectPath } from "./constants";

test.describe("viewer authorization", () => {
  test("viewer cannot run assessment", async ({ page }) => {
    await page.goto(projectPath("dashboard"));
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: /^Dashboard$|Welcome to ComplyLoop/i,
      }),
    ).toBeVisible();
    await page.goto(projectPath("assessments"));
    await expect(
      page.getByRole("button", { name: "Run assessment" }),
    ).toHaveCount(0);
  });

  test("viewer sees view-only notice on a finding", async ({ page }) => {
    await page.goto(projectPath("findings"));
    // Open whichever finding is listed first: earlier specs run assessments
    // against the fixture, so the seeded img-alt finding is not guaranteed to
    // be on page 1 of the (severity-sorted, paginated) list.
    await page
      .getByRole("list", { name: "Findings" })
      .getByRole("link")
      .first()
      .click();
    await expect(
      page.getByText(/view-only access|Ask a member or admin/i),
    ).toBeVisible();
  });

  test("viewer cannot configure runtime audit", async ({ page }) => {
    await page.goto(projectPath("settings"));
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Save live site URL/i }),
    ).toHaveCount(0);
    await expect(
      page.getByText(/requires an admin or owner role/i).first(),
    ).toBeVisible();
  });

  test("viewer cannot invite, export, or delete the organization", async ({
    page,
  }) => {
    await page.goto("/org");
    await expect(
      page.getByRole("heading", { name: "Organization", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Invite member" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /Export organization JSON/i }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /^Delete organization$/i }),
    ).toHaveCount(0);
    await expect(
      page.getByText(/Only owners and admins can invite/i),
    ).toBeVisible();
  });
});
