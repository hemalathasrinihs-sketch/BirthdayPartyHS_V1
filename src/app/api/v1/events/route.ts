import { auth } from "@/auth";
import { createEvent } from "@/modules/events/events.service";
import { eventErrorResponse } from "@/modules/events/events.http";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json(
      { error: { code: "UNAUTHORIZED", message: "Organizer session is required." } },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: { code: "VALIDATION_ERROR", message: "A valid JSON event is required." } },
      { status: 400 },
    );
  }

  try {
    const result = await createEvent({
      googleSubject: session.user.id,
      idempotencyKey: request.headers.get("Idempotency-Key") ?? "",
      event: body,
    });
    return Response.json(
      { data: result.response, meta: { replayed: result.replayed } },
      { status: result.status },
    );
  } catch (error) {
    return eventErrorResponse(error);
  }
}
