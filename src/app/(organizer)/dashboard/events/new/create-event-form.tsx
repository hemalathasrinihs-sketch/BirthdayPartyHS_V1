"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { EVENT_THEMES } from "@/modules/events/event-themes";

type ApiError = { error?: { message?: string; details?: Array<{ field: string; issue: string }> } };

export default function CreateEventForm() {
  const router = useRouter();
  const idempotencyKey = useRef<string | undefined>(undefined);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");
    setFieldErrors({});
    const values = new FormData(event.currentTarget);
    idempotencyKey.current ??= crypto.randomUUID();
    const venueName = values.get("venueName")?.toString().trim();
    const venueAddress = values.get("venueAddress")?.toString().trim();

    try {
      const response = await fetch("/api/v1/events", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey.current,
        },
        body: JSON.stringify({
          childName: values.get("childName"),
          eventDate: values.get("eventDate"),
          timezone: values.get("timezone"),
          theme: values.get("theme"),
          ...(venueName || venueAddress
            ? { venue: { name: venueName || undefined, address: venueAddress || undefined } }
            : {}),
        }),
      });
      if (!response.ok) {
        const result = (await response.json()) as ApiError;
        const nextFieldErrors: Record<string, string> = {};
        for (const detail of result.error?.details ?? []) {
          nextFieldErrors[detail.field] = detail.issue;
        }
        setFieldErrors(nextFieldErrors);
        setError(
          result.error?.message ??
            "The event could not be created. Check your details and try again.",
        );
        return;
      }
      router.replace("/dashboard");
      router.refresh();
    } catch {
      setError("We could not reach the server. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-8 space-y-7">
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="block text-sm font-medium text-stone-800">
          Child&apos;s name <span aria-hidden="true">*</span>
          <input
            name="childName"
            required
            autoComplete="off"
            className="mt-2 w-full rounded-xl border border-stone-300 bg-white px-4 py-3"
            aria-invalid={Boolean(fieldErrors.childName)}
            aria-describedby={fieldErrors.childName ? "childName-error" : undefined}
          />
          {fieldErrors.childName && (
            <span id="childName-error" className="mt-1 block text-rose-700">
              {fieldErrors.childName}
            </span>
          )}
        </label>
        <label className="block text-sm font-medium text-stone-800">
          Birthday date <span aria-hidden="true">*</span>
          <input
            name="eventDate"
            type="date"
            required
            className="mt-2 w-full rounded-xl border border-stone-300 bg-white px-4 py-3"
            aria-invalid={Boolean(fieldErrors.eventDate)}
            aria-describedby={fieldErrors.eventDate ? "eventDate-error" : undefined}
          />
          {fieldErrors.eventDate && (
            <span id="eventDate-error" className="mt-1 block text-rose-700">
              {fieldErrors.eventDate}
            </span>
          )}
        </label>
        <label className="block text-sm font-medium text-stone-800">
          Event timezone <span aria-hidden="true">*</span>
          <input
            name="timezone"
            required
            defaultValue="Asia/Kolkata"
            placeholder="Asia/Kolkata"
            className="mt-2 w-full rounded-xl border border-stone-300 bg-white px-4 py-3"
            aria-invalid={Boolean(fieldErrors.timezone)}
            aria-describedby={fieldErrors.timezone ? "timezone-error" : undefined}
          />
          {fieldErrors.timezone && (
            <span id="timezone-error" className="mt-1 block text-rose-700">
              {fieldErrors.timezone}
            </span>
          )}
          <span className="mt-1 block text-xs font-normal text-stone-500">
            Enter an IANA timezone, such as Asia/Kolkata.
          </span>
        </label>
        <label className="block text-sm font-medium text-stone-800">
          Birthday theme <span aria-hidden="true">*</span>
          <select
            name="theme"
            required
            defaultValue="superhero"
            className="mt-2 w-full rounded-xl border border-stone-300 bg-white px-4 py-3"
            aria-invalid={Boolean(fieldErrors.theme)}
          >
            {EVENT_THEMES.map((theme) => (
              <option key={theme.id} value={theme.id}>
                {theme.label}
              </option>
            ))}
          </select>
          {fieldErrors.theme && (
            <span className="mt-1 block text-rose-700">{fieldErrors.theme}</span>
          )}
        </label>
      </div>

      <fieldset className="rounded-2xl border border-stone-200 bg-white p-5">
        <legend className="px-2 text-sm font-semibold text-stone-800">Venue (optional)</legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <label className="block text-sm font-medium text-stone-800">
            Venue name
            <input
              name="venueName"
              className="mt-2 w-full rounded-xl border border-stone-300 px-4 py-3"
            />
            {fieldErrors["venue.name"] && (
              <span className="mt-1 block text-rose-700">{fieldErrors["venue.name"]}</span>
            )}
          </label>
          <label className="block text-sm font-medium text-stone-800">
            Address
            <input
              name="venueAddress"
              autoComplete="street-address"
              className="mt-2 w-full rounded-xl border border-stone-300 px-4 py-3"
            />
          </label>
        </div>
      </fieldset>

      {error && (
        <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="submit"
          disabled={submitting}
          className="rounded-xl bg-orange-700 px-6 py-3 font-semibold text-white hover:bg-orange-800 disabled:cursor-wait disabled:opacity-60"
        >
          {submitting ? "Creating event…" : "Create event"}
        </button>
        <p className="text-xs text-stone-500">
          Your event will appear on your organizer dashboard.
        </p>
      </div>
    </form>
  );
}
