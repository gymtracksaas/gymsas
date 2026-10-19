/**
 * The loading state of the application review queue (GYM-77).
 *
 * The queue is rendered on the server, so the browser shows this while the
 * page is being produced. It is a loading state and nothing else: it never
 * claims that there are no applications, and it never offers a decision.
 */
export default function ApplicationsLoading() {
  return (
    <section aria-busy="true">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-widest text-emerald-400">
            Admin review
          </p>
          <h1 className="mt-2 text-3xl font-semibold">Applications</h1>
          <p className="mt-2 text-slate-300">Loading the review queue…</p>
        </div>
      </div>
      <div className="mt-6 animate-pulse rounded-lg border border-slate-800 bg-slate-900 px-4 py-4">
        <p className="text-sm text-slate-300">Please wait…</p>
      </div>
    </section>
  );
}
