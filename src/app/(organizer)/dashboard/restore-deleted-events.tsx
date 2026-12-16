"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatEventDate, formatRecoveryRemaining } from "@/modules/events/dashboard-format";
import { getEventThemeLabel } from "@/modules/events/event-themes";

type RecoverableEvent = {
  id: string;
  childName: string;
  eventDate: string;
  timezone: string;
  theme: string;
  purgeAt: Date | null;
  canRestore: boolean;
};

type RestoreNotice = { kind: "success" | "error"; text: string };

export default function RestoreDeletedEvents({
  events,
  now,
}: {
  events: RecoverableEvent[];
  now: Date;
}) {
  const router = useRouter();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<RestoreNotice | null>(null);

  async function restore(event: RecoverableEvent) {
    if (!event.canRestore || pendingId) return;
    setPendingId(event.id);
    setNotice(null);
    try {
      const response = await fetch(`/api/v1/events/${encodeURIComponent(event.id)}/restore`, {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      const result = (await response.json().catch(() => null)) as {
        error?: { code?: string; message?: string };
        data?: { status?: string };
      } | null;
      if (!response.ok) {
        const error = result?.error;
        const message =
          response.status === 409 && error?.code === "ACTIVE_EVENT_CONFLICT"
            ? "An organizer has joined another active event. This event remains deleted; resolve the conflict before trying again."
            : response.status === 410
              ? "The 30-day recovery period has ended. Refresh the dashboard for the latest status."
              : response.status === 401
                ? "Your session has expired. Sign in again to restore this event."
                : (error?.message ?? "We could not restore this event. Please try again.");
        setNotice({ kind: "error", text: message });
        if (response.status === 410) router.refresh();
        return;
      }
      const state = result?.data?.status === "ACTIVE" ? "active" : "archived";
      setNotice({
        kind: "success",
        text: `Event restored as ${state}. Refreshing your dashboard…`,
      });
      router.refresh();
    } catch {
      setNotice({
        kind: "error",
        text: "We could not reach the server. Check your connection and try again.",
      });
    } finally {
      setPendingId(null);
    }
  }

  return (
    <div>
      {notice && (
        <p
          className={`mb-4 rounded-2xl px-4 py-3 text-sm ${
            notice.kind === "success"
              ? "bg-emerald-50 text-emerald-900"
              : "bg-rose-50 text-rose-900"
          }`}
          role={notice.kind === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      )}
      {events.length === 0 ? (
        <p className="rounded-2xl border border-stone-200 bg-white p-5 text-sm text-stone-600">
          There are no deleted events to recover.
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {events.map((event) => (
            <article
              key={event.id}
              className="rounded-3xl border border-rose-100 bg-white p-5 shadow-sm"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-sm text-stone-500">{getEventThemeLabel(event.theme)}</p>
                  <h3 className="mt-1 text-lg font-semibold text-stone-900">
                    {event.childName}&apos;s birthday
                  </h3>
                  <p className="mt-1 text-sm text-stone-600">{formatEventDate(event.eventDate)}</p>
                </div>
                <p className="rounded-full bg-rose-50 px-3 py-1 text-xs font-semibold text-rose-800">
                  Deleted
                </p>
              </div>
              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 pt-4">
                <p className="text-sm text-stone-600">
                  {formatRecoveryRemaining(event.purgeAt, now)}
                </p>
                {event.canRestore ? (
                  <button
                    className="rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-stone-700 disabled:cursor-wait disabled:opacity-60"
                    disabled={pendingId !== null}
                    onClick={() => void restore(event)}
                    type="button"
                  >
                    {pendingId === event.id ? "Restoring…" : "Restore event"}
                  </button>
                ) : (
                  <span className="text-sm font-medium text-stone-500">
                    Restoration unavailable
                  </span>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
