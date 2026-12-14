export default function DashboardLoading() {
  return (
    <main className="mx-auto min-h-screen max-w-7xl animate-pulse px-5 py-10 sm:px-8 sm:py-14">
      <div className="h-48 rounded-[2rem] bg-stone-200" />
      <div className="mt-12 h-8 w-40 rounded bg-stone-200" />
      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <div className="h-72 rounded-3xl bg-stone-100" />
        <div className="h-72 rounded-3xl bg-stone-100" />
      </div>
      <p className="sr-only" role="status">
        Loading your dashboard
      </p>
    </main>
  );
}
