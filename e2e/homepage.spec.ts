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

test("unauthenticated users cannot open the Create Event page", async ({ page }) => {
  await page.goto("/dashboard/events/new");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Organizer sign in" })).toBeVisible();
});

test("the event creation API rejects requests without an authenticated organizer", async ({
  page,
}) => {
  const response = await page.request.post("/api/v1/events", {
    headers: { "Idempotency-Key": "4bcb409a-81b5-47a7-9ae8-6f9ac9b65708" },
    data: {},
  });
  expect(response.status()).toBe(401);
});

test("event details require a signed-in organizer", async ({ page, request }) => {
  const id = "0123456789abcdef01234567";
  await page.goto("/dashboard/events/" + id);
  await expect(page).toHaveURL(/\/sign-in/);
  const api = "/api/v1/events/" + id;
  expect((await request.get(api)).status()).toBe(401);
  expect((await request.patch(api, { data: { theme: "princess" } })).status()).toBe(401);
});
