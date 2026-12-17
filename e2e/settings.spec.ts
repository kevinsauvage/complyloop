import { expect, test } from "@playwright/test";

import { projectPath } from "./constants";

test.describe("project settings", () => {
  test("shows connected project and runtime audit form", async ({ page }) => {
    await page.goto(projectPath("settings"));
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(
      page.getByRole("link", { name: "e2e/sample-app" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Live site URL" }),
    ).toBeVisible();
    await expect(page.getByLabel(/Live site URL/i)).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Save live site URL/i }),
    ).toBeVisible();
  });

  test("offers the sitemap picker alongside a manual path field", async ({
    page,
  }) => {
    await page.goto(projectPath("settings"));

    const pages = page.getByRole("group", { name: "Pages to audit" });
    await expect(pages).toBeVisible();
    await expect(
      pages.getByRole("button", { name: /Load pages/i }),
    ).toBeVisible();
    await expect(
      pages.getByLabel(/Add a page that is not in the sitemap/i),
    ).toBeVisible();
    // The scan's page budget is stated, not implied.
    await expect(pages.getByText(/audits up to \d+ pages/i)).toBeVisible();
  });

  test("rejects localhost runtime audit URLs", async ({ page }) => {
    await page.goto(projectPath("settings"));
    await page.getByLabel(/Live site URL/i).fill("http://localhost:3000");
    await page.getByRole("button", { name: /Save live site URL/i }).click();

    await expect(
      page
        .getByText(/cannot target localhost, private, or metadata hosts/i)
        .first(),
    ).toBeVisible({ timeout: 15_000 });

    // Unsafe value must not be persisted.
    await page.reload();
    await expect(page.getByLabel(/Live site URL/i)).toHaveValue("");
  });
});
