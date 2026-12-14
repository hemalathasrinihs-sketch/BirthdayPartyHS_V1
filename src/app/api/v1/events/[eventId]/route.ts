import { auth } from "@/auth";
import { eventIdSchema, lifecycleEventResponseSchema } from "@/modules/events/events.schemas";
import { deleteEvent } from "@/modules/events/events.service";
import { eventDataResponse, eventErrorResponse } from "@/modules/events/events.http";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ eventId: string }> };

export async function DELETE(_request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user?.id)
    return Response.json(
      { error: { code: "UNAUTHORIZED", message: "Organizer session is required." } },
      { status: 401 },
    );
  try {
    const { eventId } = await context.params;
    const id = eventIdSchema.parse(eventId);
    const event = await deleteEvent({ eventId: id, googleSubject: session.user.id });
    const data = lifecycleEventResponseSchema.parse({
      status: event.status,
      deletedAt: event.deletedAt?.toISOString() ?? null,
      purgeAt: event.purgeAt?.toISOString() ?? null,
    });
    return eventDataResponse(data);
  } catch (error) {
    return eventErrorResponse(error);
  }
}
