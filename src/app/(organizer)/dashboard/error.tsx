"use client";

export default function DashboardError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-2xl flex-col justify-center px-6 py-16">
      <p className="text-sm font-semibold uppercase tracking-[0.14em] text-rose-700">
        Dashboard unavailable
      </p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight">
        We couldn&apos;t load your events
      </h1>
      <p className="mt-3 text-stone-600">
        Your events are unchanged. Check your connection and try loading the dashboard again.
      </p>
      <button
        className="mt-7 w-fit rounded-xl bg-stone-900 px-5 py-3 text-sm font-semibold text-white hover:bg-stone-700"
        onClick={reset}
        type="button"
      >
        Try again
      </button>
    </main>
  );
}
