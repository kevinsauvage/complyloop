import { expect, test } from "@playwright/test";

import { projectFindingPath, projectPath } from "./constants";

/**
 * Additional compliance loops beyond assess → remediate → verify
 * (covered in core-loop.spec.ts).
 */
test.describe("compliance loops", () => {
  test("assess → record requirement exception → evidence", async ({ page }) => {
    await page.goto(projectPath("dashboard"));
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: /^Dashboard$|Welcome to ComplyLoop/i,
      }),
    ).toBeVisible();

    await page.goto(projectPath("assessments"));
    await page.getByRole("button", { name: "Run assessment" }).click();
    await expect(
      page
        .locator("[data-sonner-toast]")
        .filter({ hasText: /Assessment complete/i }),
    ).toBeVisible({ timeout: 60_000 });

    await page
      .getByRole("navigation", { name: "Project" })
      .getByRole("link", { name: /Requirements/ })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "Requirements", exact: true }),
    ).toBeVisible();

    // Exception entry is a collapsible per requirement: the trigger is named
    // exactly "Record exception" (the old "(N/A…)" suffix is gone; the reason
    // select inside defaults to "Not applicable").
    const exceptionTrigger = page
      .getByRole("button", {
        name: "Record exception",
        exact: true,
      })
      .first();
    await expect(exceptionTrigger).toBeVisible({ timeout: 15_000 });
    await exceptionTrigger.click();

    const note = page.getByLabel(/Note \(required/i).first();
    await expect(note).toBeVisible();
    await note.fill("E2E exception: marketing microsite out of scope.");

    // Scope the submit to the opened form: the trigger above shares the
    // exact accessible name, so an unscoped click would re-collapse it.
    const exceptionForm = page.locator("form").filter({ has: note }).first();
    await exceptionForm
      .getByRole("button", { name: "Record exception", exact: true })
      .click();

    // Success toast is ephemeral after `refresh()`; assert durable exception UI.
    await expect(
      page.getByText(/marketing microsite out of scope/i).first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByText(/Exception:\s*not applicable/i).first(),
    ).toBeVisible();

    await page
      .getByRole("navigation", { name: "Project" })
      .getByRole("link", { name: /Evidence/ })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "Evidence", exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByText(/exception|marketing microsite|requirement_exception/i)
        .first(),
    ).toBeVisible();
  });

  test("dismiss finding → evidence trail retains reason", async ({ page }) => {
    await page.goto(projectFindingPath("e2e-finding-img-alt"));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await page.getByRole("button", { name: /Dismiss…/ }).click();
    await page
      .getByLabel(/Note \(kept as evidence\)/i)
      .fill("E2E dismiss: false positive in fixture.");
    await page.getByRole("button", { name: "Dismiss finding" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(
      confirm.getByRole("heading", { name: /Dismiss finding/i }),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "Dismiss finding" }).click();

    await expect(page.getByText(/Finding dismissed/i).first()).toBeVisible({
      timeout: 15_000,
    });

    await page
      .getByRole("navigation", { name: "Project" })
      .getByRole("link", { name: /Evidence/ })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: "Evidence", exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByText(/Finding dismissed|finding_dismissed|false_positive/i)
        .first(),
    ).toBeVisible();
  });

  test("HTML compliance report is structured and printable", async ({
    page,
  }) => {
    const response = await page.goto(`${projectPath("evidence")}/report/html`);
    expect(response?.ok()).toBeTruthy();
    await expect(
      page.getByRole("heading", { name: /Audit report/i }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Summary" })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Requirements" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Evidence trail" }),
    ).toBeVisible();
    const printButton = page.getByRole("button", {
      name: /Print \/ Save as PDF/i,
    });
    await expect(printButton).toBeVisible();
    // The page CSP blocks inline handlers: prove the click really prints.
    await page.evaluate(() => {
      const target = window as Window & { printed?: boolean };
      target.printed = false;
      target.print = () => {
        target.printed = true;
      };
    });
    await printButton.click();
    await expect
      .poll(() =>
        page.evaluate(() => (window as Window & { printed?: boolean }).printed),
      )
      .toBe(true);
  });
});
