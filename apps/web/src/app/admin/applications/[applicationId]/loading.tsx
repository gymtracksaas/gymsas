/**
 * The loading state of one application (GYM-77).
 *
 * The detail is rendered on the server, so the browser shows this while the
 * page is being produced. It never shows an applicant field, a decision state
 * or a control: a loading state is not an answer.
 */
export default function ApplicationLoading() {
  return (
    <section aria-busy="true">
      <h1 className="text-3xl font-semibold">Application</h1>
      <div className="mt-6 animate-pulse rounded-lg border border-slate-800 bg-slate-900 px-4 py-4">
        <p className="text-sm text-slate-300">Loading the application…</p>
      </div>
    </section>
  );
}
