import Link from "next/link";
import { auth, signOut } from "@/auth";
import { getEventCountdown, formatEventDate } from "@/modules/events/dashboard-format";
import { getOrganizerDashboard, type DashboardEvent } from "@/modules/events/dashboard.service";
import { redirect } from "next/navigation";
import RestoreDeletedEvents from "./restore-deleted-events";
import { getEventThemeLabel } from "@/modules/events/event-themes";

function EventCard({ event, now }: { event: DashboardEvent; now: Date }) {
  const countdown = getEventCountdown(event.eventDate, event.timezone, now);
  const location = event.venue
    ? [event.venue.venueName, event.venue.address].filter(Boolean).join(" · ")
    : "";

  return (
    <article className="rounded-3xl border border-stone-200 bg-white p-6 shadow-sm shadow-stone-200/50">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-stone-500">{getEventThemeLabel(event.theme)}</p>
          <h3 className="mt-2 text-2xl font-semibold tracking-tight text-stone-900">
            {event.childName}&apos;s birthday
          </h3>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-semibold ${
            event.status === "ACTIVE"
              ? "bg-emerald-50 text-emerald-800"
              : "bg-stone-100 text-stone-700"
          }`}
        >
          {event.status === "ACTIVE" ? "Active" : "Archived"}
        </span>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <div className="rounded-2xl bg-orange-50 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-orange-800">
            {countdown}
          </p>
          <p className="mt-1 text-lg font-semibold text-stone-900">
            {formatEventDate(event.eventDate)}
          </p>
        </div>
        <div className="rounded-2xl bg-stone-50 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">Your role</p>
          <p className="mt-1 text-lg font-semibold text-stone-900">
            {event.role === "OWNER" ? "Owner" : "Co-organizer"}
          </p>
        </div>
      </div>

      <dl className="mt-5 grid gap-x-6 gap-y-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-stone-500">Event timezone</dt>
          <dd className="mt-1 font-medium text-stone-800">{event.timezone}</dd>
        </div>
        {location && (
          <div>
            <dt className="text-stone-500">Venue</dt>
            <dd className="mt-1 font-medium text-stone-800">{location}</dd>
          </div>
        )}
      </dl>

      <div className="mt-6 border-t border-stone-100 pt-5">
        <h4 className="text-sm font-semibold text-stone-800">Organizers</h4>
        <ul className="mt-3 flex flex-wrap gap-2">
          {event.organizers.map((organizer) => (
            <li
              key={`${organizer.role}-${organizer.email}`}
              className="rounded-full border border-stone-200 px-3 py-1.5 text-xs text-stone-600"
            >
              <span className="font-semibold text-stone-800">
                {organizer.role === "OWNER" ? "Owner" : "Co-organizer"}
              </span>
              <span className="ml-2">{organizer.email}</span>
            </li>
          ))}
        </ul>
      </div>
      <Link
        className="mt-5 inline-block font-semibold text-orange-800"
        href={`/dashboard/events/${event.id}`}
      >
        View event
      </Link>
    </article>
  );
}

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/sign-in");
  const now = new Date();
  const dashboard = await getOrganizerDashboard(session.user.id, now);

  return (
    <main className="min-h-screen bg-[#faf8f5] text-stone-900">
      <header className="border-b border-stone-200/80 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 py-5 sm:px-8">
          <Link href="/dashboard" className="text-lg font-bold tracking-tight text-stone-900">
            Make my Birthday Party
          </Link>
          <nav aria-label="Dashboard navigation" className="flex items-center gap-4 sm:gap-7">
            <a className="text-sm font-medium text-stone-700 hover:text-orange-800" href="#events">
              Events
            </a>
            <a
              className="hidden text-sm font-medium text-stone-700 hover:text-orange-800 sm:inline"
              href="#archived-events"
            >
              Archived
            </a>
            {dashboard.canSeeDeletedEvents && (
              <a
                className="hidden text-sm font-medium text-stone-700 hover:text-orange-800 sm:inline"
                href="#recently-deleted"
              >
                Recently deleted
              </a>
            )}
            <form
              action={async () => {
                "use server";
                await signOut({ redirectTo: "/sign-in" });
              }}
            >
              <button
                className="text-sm font-semibold text-stone-500 hover:text-stone-900"
                type="submit"
              >
                Sign out
              </button>
            </form>
          </nav>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-5 py-10 sm:px-8 sm:py-14">
        <section className="overflow-hidden rounded-[2rem] bg-stone-900 px-6 py-9 text-white sm:px-10 sm:py-12">
          <p className="text-sm font-semibold uppercase tracking-[0.16em] text-orange-200">
            Organizer workspace
          </p>
          <div className="mt-3 flex flex-col justify-between gap-6 sm:flex-row sm:items-end">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
                Welcome{dashboard.organizerName ? `, ${dashboard.organizerName}` : " back"}
              </h1>
              <p className="mt-3 max-w-xl text-sm leading-6 text-stone-300 sm:text-base">
                Your events, all together. Keep the important details close and the planning simple.
              </p>
            </div>
            <p className="text-sm text-stone-300">{dashboard.organizerEmail}</p>
          </div>
        </section>

        <section id="events" className="mt-12 scroll-mt-8">
          <div className="mb-5 flex items-end justify-between gap-4">
            <div>
              <p className="text-sm font-semibold uppercase tracking-[0.14em] text-orange-800">
                Your workspace
              </p>
              <h2 className="mt-2 text-2xl font-semibold tracking-tight">Events</h2>
            </div>
            <Link
              href="/dashboard/events/new"
              className="rounded-xl bg-orange-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-orange-800"
            >
              Create event
            </Link>
          </div>

          {dashboard.activeEvents.length > 0 ? (
            <div className="grid gap-5 lg:grid-cols-2">
              {dashboard.activeEvents.map((event) => (
                <EventCard key={event.id} event={event} now={now} />
              ))}
            </div>
          ) : (
            <div className="rounded-3xl border border-dashed border-stone-300 bg-white px-6 py-10 text-center">
              <p className="text-lg font-semibold">No active event yet</p>
              <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-stone-600">
                When you create an event or accept an invitation, it will appear here.
              </p>
            </div>
          )}
        </section>

        <section id="archived-events" className="mt-12 scroll-mt-8">
          <div className="mb-5">
            <p className="text-sm font-semibold uppercase tracking-[0.14em] text-stone-500">
              Past celebrations
            </p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight">Archived events</h2>
          </div>
          {dashboard.archivedEvents.length > 0 ? (
            <div className="grid gap-5 lg:grid-cols-2">
              {dashboard.archivedEvents.map((event) => (
                <EventCard key={event.id} event={event} now={now} />
              ))}
            </div>
          ) : (
            <p className="rounded-2xl border border-stone-200 bg-white p-5 text-sm text-stone-600">
              Archived events will appear here for reference.
            </p>
          )}
        </section>

        {dashboard.canSeeDeletedEvents && (
          <section id="recently-deleted" className="mt-12 scroll-mt-8">
            <div className="mb-5">
              <p className="text-sm font-semibold uppercase tracking-[0.14em] text-rose-700">
                Owner only
              </p>
              <h2 className="mt-2 text-2xl font-semibold tracking-tight">Recently deleted</h2>
              <p className="mt-2 text-sm text-stone-600">
                Restore an event during its 30-day recovery period.
              </p>
            </div>
            <RestoreDeletedEvents
              events={dashboard.deletedEvents
                .filter((event) => event.role === "OWNER")
                .map(({ id, childName, eventDate, timezone, theme, purgeAt, canRestore }) => ({
                  id,
                  childName,
                  eventDate,
                  timezone,
                  theme,
                  purgeAt,
                  canRestore,
                }))}
              now={now}
            />
          </section>
        )}
      </div>
    </main>
  );
}
