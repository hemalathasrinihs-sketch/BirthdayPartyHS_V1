import { expect, test } from "@playwright/test";

test("public homepage links to organizer sign-in", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /big day/i })).toBeVisible();
  await expect(page.getByRole("link", { name: "Organizer sign in" })).toHaveAttribute(
    "href",
    "/sign-in",
  );
});

test("unauthenticated organizers are redirected away from the dashboard", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Organizer sign in" })).toBeVisible();
});
