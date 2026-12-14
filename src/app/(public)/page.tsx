import Link from "next/link";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col justify-center px-6 py-16">
      <p className="mb-3 text-sm font-semibold uppercase tracking-[0.18em] text-orange-700">
        Make my Birthday Party
      </p>
      <h1 className="max-w-2xl text-4xl font-bold tracking-tight sm:text-6xl">
        A little more joy in planning a big day.
      </h1>
      <p className="mt-6 max-w-xl text-lg leading-8 text-stone-600">
        Sign in to see your events, check the countdown and manage your organizer workspace.
      </p>
      <Link
        className="mt-8 w-fit rounded-lg bg-orange-700 px-5 py-3 font-semibold text-white hover:bg-orange-800"
        href="/sign-in"
      >
        Organizer sign in
      </Link>
    </main>
  );
}
