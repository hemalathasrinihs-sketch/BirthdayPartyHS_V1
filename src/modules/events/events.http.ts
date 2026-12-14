import { ZodError } from "zod";
import { EventServiceError } from "@/modules/events/events.service";

export function eventErrorResponse(error: unknown): Response {
  if (error instanceof ZodError) {
    return Response.json(
      { error: { code: "VALIDATION_ERROR", message: "The request is invalid." } },
      { status: 400 },
    );
  }
  if (error instanceof EventServiceError) {
    const status =
      error.code === "USER_NOT_FOUND" || error.code === "EVENT_NOT_FOUND"
        ? 404
        : error.code === "ACTIVE_EVENT_CONFLICT" ||
            error.code === "EVENT_CHANGED" ||
            error.code === "EVENT_NOT_DELETED" ||
            error.code === "EVENT_NOT_ACTIVE" ||
            error.code === "EVENT_LIFECYCLE_INVARIANT" ||
            error.code === "ACTIVE_MEMBERSHIP_INVARIANT" ||
            error.code === "EVENT_MEMBERSHIP_INVARIANT"
          ? 409
          : error.code === "RESTORE_WINDOW_EXPIRED"
            ? 410
            : error.code === "INVALID_TIME"
              ? 400
              : 403;
    return Response.json({ error: { code: error.code, message: error.message } }, { status });
  }
  return Response.json(
    { error: { code: "INTERNAL_ERROR", message: "The event request could not be completed." } },
    { status: 500 },
  );
}

export function eventDataResponse<T>(data: T, status = 200): Response {
  return Response.json({ data, meta: {} }, { status });
}
