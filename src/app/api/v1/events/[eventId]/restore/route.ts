import { auth } from "@/auth";
import { eventIdSchema, lifecycleEventResponseSchema } from "@/modules/events/events.schemas";
import { eventDataResponse, eventErrorResponse } from "@/modules/events/events.http";
import { restoreEvent } from "@/modules/events/events.service";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ eventId: string }> };

export async function POST(_request: Request, context: RouteContext) {
  const session = await auth();
  if (!session?.user?.id)
    return Response.json(
      { error: { code: "UNAUTHORIZED", message: "Organizer session is required." } },
      { status: 401 },
    );
  try {
    const { eventId } = await context.params;
    const id = eventIdSchema.parse(eventId);
    const event = await restoreEvent({ eventId: id, googleSubject: session.user.id });
    return eventDataResponse(
      lifecycleEventResponseSchema.parse({
        status: event.status,
        deletedAt: event.deletedAt?.toISOString() ?? null,
        purgeAt: event.purgeAt?.toISOString() ?? null,
      }),
    );
  } catch (error) {
    return eventErrorResponse(error);
  }
}
