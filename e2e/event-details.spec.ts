import { test, expect } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";
import { randomUUID } from "node:crypto";
import { getMongoIntegrationTestConfiguration } from "../scripts/mongodb-test-configuration.mjs";

const config = getMongoIntegrationTestConfiguration(process.env);
test("organizers edit permitted fields and see saved dashboard details", async ({
  page,
  context,
}) => {
  const secret = process.env.E2E_SESSION_SECRET;
  test.setTimeout(60_000);
  if (!config.enabled || !secret) {
    test.skip(true, "Requires guarded local MongoDB and an isolated Auth.js test secret");
    return;
  }
  expect(process.env.AUTH_SECRET).toBe(secret);
  expect(process.env.MONGODB_URI).toBe(config.uri);
  expect(process.env.MONGODB_DB).toBe(config.databaseName);
  const { encode } = await import("next-auth/jwt");
  const client = new MongoClient(config.uri);
  const db = client.db(config.databaseName);
  const now = new Date();
  const eventId = new ObjectId();
  const address = "12 Lake Road\r\nSecond floor";
  const filter = { _id: eventId };
  async function save(expected: object) {
    const response = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().endsWith("/api/v1/events/" + eventId),
    );
    await page.getByText("Save changes").click();
    const result = await response;
    expect(result.request().postDataJSON()).toEqual(expected);
    expect(result.status()).toBe(200);
    await expect(page.getByText("Changes saved.")).toBeVisible();
  }
  const users = ["OWNER", "CO_ORGANIZER"].map((role) => ({
    _id: new ObjectId(),
    googleSubject: randomUUID(),
    email: randomUUID() + "@example.com",
    displayName: role,
    createdAt: now,
    updatedAt: now,
  }));
  const salt = "authjs.session-token";
  async function login(index: number) {
    const value = await encode({
      secret: secret!,
      salt,
      token: { sub: users[index].googleSubject, email: users[index].email },
    });
    await context.addCookies([{ name: salt, value, url: "http://127.0.0.1:3000" }]);
    await page.goto("/dashboard");
    await page.getByRole("link", { name: "View event" }).click();
    await expect(page.getByRole("heading", { name: /birthday/ })).toBeVisible();
    await page.getByRole("button", { name: "Edit event" }).click();
  }
  try {
    await db.collection("users").insertMany(users);
    await db.collection("events").insertOne({
      _id: eventId,
      ownerId: users[0]._id,
      childName: "Ari",
      eventDate: "2099-01-01",
      timezone: "UTC",
      archiveAt: new Date("2099-01-08T00:00:00Z"),
      theme: "superhero",
      venue: { address },
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    });
    for (const user of users) {
      const member = {
        eventId,
        userId: user._id,
        role: user.displayName,
        createdAt: now,
        updatedAt: now,
      };
      await db
        .collection("eventMembers")
        .insertOne({ ...member, email: user.email, status: "ACTIVE" });
      await db.collection("activeEventMemberships").insertOne(member);
    }
    await login(0);
    await page.getByLabel("Child name").fill("Mira");
    await save({ childName: "Mira" });
    await expect(page.getByRole("heading", { name: /Mira/ })).toBeVisible();
    await page.getByText("Back to dashboard").click();
    await expect(page.getByRole("heading", { name: /Mira/ })).toBeVisible();
    await login(1);
    await expect(page.getByLabel("Child name")).toHaveCount(0);
    const field = page.getByRole("textbox", { name: "Address", exact: true });
    await expect(field).toHaveValue("12 Lake Road\nSecond floor");
    await field.fill("Temporary");
    await field.fill("12 Lake Road\nSecond floor");
    await page.getByLabel("Theme").selectOption("jungle_safari");
    await save({ theme: "jungle_safari" });
    await expect(page.getByText("Jungle Safari", { exact: true })).toBeVisible();
    expect((await db.collection("events").findOne(filter))?.venue).toEqual({ address });
    await page.getByRole("button", { name: "Edit event" }).click();
    await page.getByLabel("Venue name").fill("Park");
    await save({ venue: { name: "Park" } });
    await expect(page.getByText("Park", { exact: true })).toBeVisible();
    expect((await db.collection("events").findOne(filter))?.venue).toEqual({
      address,
      venueName: "Park",
    });
    await page.getByRole("button", { name: "Edit event" }).click();
    const updated = "23 Oak Street\nHall B\nFirst floor";
    await field.fill(updated);
    await save({ venue: { address: updated } });
    const before = await db.collection("events").findOne(filter);
    expect(before?.venue).toEqual({ address: updated, venueName: "Park" });
    expect(
      (
        await page.request.patch("/api/v1/events/" + eventId, {
          data: { childName: "Denied", venue: { address: "Denied" } },
        })
      ).status(),
    ).toBe(403);
    expect(await db.collection("events").findOne(filter)).toEqual(before);
  } finally {
    try {
      for (const collection of ["activeEventMemberships", "eventMembers"])
        await db.collection(collection).deleteMany({ eventId });
      await db.collection("events").deleteOne({ _id: eventId });
      await db.collection("users").deleteMany({ _id: { $in: users.map((user) => user._id) } });
    } finally {
      await client.close();
    }
  }
});
