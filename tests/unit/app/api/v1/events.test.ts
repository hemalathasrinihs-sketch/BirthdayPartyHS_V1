import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  createEvent: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/modules/events/events.service", () => ({
  createEvent: mocks.createEvent,
  EventServiceError: class EventServiceError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));

import { POST } from "@/app/api/v1/events/route";

describe("POST /api/v1/events", () => {
  afterEach(() => vi.clearAllMocks());

  it("requires an authenticated session before validating or creating an event", async () => {
    mocks.auth.mockResolvedValue(null);
    const response = await POST(
      new Request("http://localhost/api/v1/events", { method: "POST", body: "{}" }),
    );

    expect(response.status).toBe(401);
    expect(mocks.createEvent).not.toHaveBeenCalled();
  });

  it("takes the Google subject from the session and forwards the idempotency key", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "google-subject" } });
    mocks.createEvent.mockResolvedValue({
      response: { event: { id: "a".repeat(24), status: "ACTIVE" } },
      status: 201,
      replayed: false,
    });
    const body = { childName: "Aarav", ownerId: "untrusted-client-value" };
    const response = await POST(
      new Request("http://localhost/api/v1/events", {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": "request-key" },
        body: JSON.stringify(body),
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.createEvent).toHaveBeenCalledWith({
      googleSubject: "google-subject",
      idempotencyKey: "request-key",
      event: body,
    });
  });
});
