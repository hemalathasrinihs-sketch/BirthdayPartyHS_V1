import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { eventIdSchema } from "@/modules/events/events.schemas";
import { getEventDetails, EventServiceError } from "@/modules/events/events.service";
import EventDetails from "./event-details";

export default async function Page({ params }: { params: Promise<{ eventId: string }> }) {
  const session = await auth();
  if (!session?.user?.id) redirect("/sign-in");
  const { eventId } = await params;
  if (!eventIdSchema.safeParse(eventId).success) notFound();
  const event = await getEventDetails({ eventId, googleSubject: session.user.id }).catch(
    (error) => {
      if (
        error instanceof EventServiceError &&
        ["EVENT_NOT_FOUND", "USER_NOT_FOUND"].includes(error.code)
      )
        notFound();
      throw error;
    },
  );
  return (
    <main className="min-h-screen bg-[#faf8f5] px-5 py-10 text-stone-900">
      <div className="mx-auto max-w-2xl">
        <Link className="font-semibold text-orange-800" href="/dashboard">
          Back to dashboard
        </Link>
        <EventDetails key={event.id} event={event} />
      </div>
    </main>
  );
}
