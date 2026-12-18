"use client";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { getEventDetails } from "@/modules/events/events.service";
import { EVENT_THEMES, getEventThemeLabel } from "@/modules/events/event-themes";
import { formatEventDate } from "@/modules/events/dashboard-format";

type Details = Awaited<ReturnType<typeof getEventDetails>>;
const venueFields = {
  name: "Venue name",
  address: "Address",
  contactName: "Contact name",
  contactPhone: "Contact phone",
  mapsUrl: "Map URL",
} as const;
const keys = Object.keys(venueFields) as (keyof typeof venueFields)[];
const control =
  "mt-2 block w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-stone-900";
const primary =
  "rounded-xl bg-orange-700 px-5 py-3 font-semibold text-white hover:bg-orange-800 disabled:opacity-50";

export default function EventDetails({ event }: { event: Details }) {
  const router = useRouter();
  const touched = useRef(new Set<string>());
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const owner = event.role === "OWNER";
  const active = event.status === "ACTIVE";
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving) return;
    const form = new FormData(e.currentTarget);
    const changes = (fields: string[], original: Record<string, unknown>) =>
      Object.fromEntries(
        fields.flatMap((key) => {
          if (!touched.current.has(key)) return [];
          const value = String(form.get(key) ?? "").trim();
          // Textareas expose LF even when the stored address uses CRLF.
          const previous = String(original[key] ?? "").replace(/\r\n?/g, "\n");
          return value === previous ? [] : [[key, value]];
        }),
      );
    const venue = changes(keys, event.venue ?? {});
    const patch: Record<string, string | typeof venue> = changes(
      owner ? ["childName", "eventDate", "timezone", "theme"] : ["theme"],
      event,
    );
    if (Object.keys(venue).length) patch.venue = venue;
    if (!Object.keys(patch).length) {
      setError("Make a change before saving.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/v1/events/" + event.id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(
          data.error?.details
            ?.map((item: { field: string; issue: string }) => item.field + " — " + item.issue)
            .join(" ") ||
            data.error?.message ||
            "Unable to save changes.",
        );
        if ([403, 404, 409].includes(response.status)) router.refresh();
        return;
      }
      setSaved(true);
      setEditing(false);
      router.refresh();
    } catch {
      setError("Unable to save changes. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <article className="mt-6 rounded-3xl border border-stone-200 bg-white p-7 shadow-sm">
      <p className="text-sm font-semibold text-orange-800">
        {owner ? "Owner" : "Co-organizer"} · {active ? "Active" : "Archived · Read-only"}
      </p>
      <h1 className="mt-2 break-words text-3xl font-semibold">{event.childName}&apos;s birthday</h1>
      {saved && (
        <p role="status" className="mt-4 text-emerald-800">
          Changes saved.
        </p>
      )}
      {editing && active ? (
        <form
          onSubmit={save}
          onChange={({ target }) => {
            if (
              target instanceof HTMLInputElement ||
              target instanceof HTMLTextAreaElement ||
              target instanceof HTMLSelectElement
            )
              touched.current.add(target.name);
          }}
        >
          <fieldset disabled={saving} className="mt-6 grid gap-5">
            {owner && (
              <>
                <label>
                  Child name
                  <input
                    className={control}
                    name="childName"
                    defaultValue={event.childName}
                    required
                  />
                </label>
                <label>
                  Birthday date
                  <input
                    className={control}
                    type="date"
                    name="eventDate"
                    defaultValue={event.eventDate}
                    required
                  />
                </label>
                <label>
                  Event timezone
                  <input
                    className={control}
                    name="timezone"
                    defaultValue={event.timezone}
                    required
                  />
                </label>
              </>
            )}
            <label>
              Theme
              <select className={control} name="theme" defaultValue={event.theme}>
                {EVENT_THEMES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            {keys.map((key) => (
              <label key={key}>
                {venueFields[key]}
                {key === "address" ? (
                  <textarea
                    className={control}
                    name={key}
                    rows={3}
                    required={!!event.venue?.address}
                    defaultValue={event.venue?.address}
                  />
                ) : (
                  <input
                    className={control}
                    type={key === "mapsUrl" ? "url" : "text"}
                    name={key}
                    required={!!event.venue?.[key]}
                    defaultValue={event.venue?.[key]}
                  />
                )}
              </label>
            ))}
            {error && (
              <p role="alert" className="text-rose-800">
                {error}
              </p>
            )}
            <div className="flex gap-5">
              <button className={primary}>{saving ? "Saving…" : "Save changes"}</button>
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  setError("");
                }}
              >
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      ) : (
        <>
          <dl className="my-7 grid gap-5 sm:grid-cols-2">
            {[
              ["Birthday date", formatEventDate(event.eventDate)],
              ["Event timezone", event.timezone],
              ["Theme", getEventThemeLabel(event.theme)],
              ...keys.map((key) => [venueFields[key], event.venue?.[key]]),
            ].map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-sm text-stone-500">{label}</dt>
                <dd className="whitespace-pre-line break-words font-medium">
                  {value || "Not provided"}
                </dd>
              </div>
            ))}
          </dl>
          {active && (
            <button
              className={primary}
              onClick={() => {
                setSaved(false);
                touched.current.clear();
                setEditing(true);
              }}
            >
              Edit event
            </button>
          )}
        </>
      )}
    </article>
  );
}
