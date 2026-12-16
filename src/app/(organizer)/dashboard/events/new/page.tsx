import Link from "next/link";
import CreateEventForm from "./create-event-form";

export default function NewEventPage() {
  return (
    <main className="mx-auto min-h-screen max-w-3xl bg-[#faf8f5] px-5 py-10 text-stone-900 sm:px-8 sm:py-14">
      <Link href="/dashboard" className="text-sm font-semibold text-orange-800 hover:underline">
        ← Back to dashboard
      </Link>
      <section className="mt-6 rounded-3xl border border-stone-200 bg-white p-6 shadow-sm sm:p-10">
        <p className="text-sm font-semibold uppercase tracking-[0.14em] text-orange-800">
          Start planning
        </p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Create a birthday event</h1>
        <p className="mt-3 text-sm leading-6 text-stone-600">
          Add the birthday details and choose the timezone used for its date and archive schedule.
        </p>
        <CreateEventForm />
      </section>
    </main>
  );
}
