import Link from "next/link";
import { redirect } from "next/navigation";

import { decideAdminAccess } from "@/lib/api/admin-access";
import { getMeContext } from "@/lib/api/me-context";

/**
 * Admin Lite shell (GYM-32).
 *
 * `/admin` now participates in the Next 16 proxy's protected list, so the proxy
 * refreshes the Supabase session and sends a signed-out visitor to `/login`.
 * The proxy is only an optimistic authentication hop — it performs no Platform
 * Admin authorization — so this layout remains the real authorization boundary
 * and re-checks the capability from the canonical `GET /v1/me/context` on every
 * request. `decideAdminAccess()` maps that normalized result onto four states:
 *
 *   - `unauthenticated` -> `/login`
 *   - `forbidden`       -> `/no-access`  (explicit denial only: a 403, or a 200
 *                         stating `platformAdmin: false`)
 *   - `unavailable`     -> render the service-problem state
 *   - `authorized`      -> render Admin Lite
 *
 * Never becomes `/no-access` on an infrastructure failure.
 */
export const dynamic = "force-dynamic";

export default async function AdminLayout({
  children,
}: LayoutProps<"/admin">) {
  const decision = decideAdminAccess(await getMeContext());

  if (decision.kind === "unauthenticated") redirect("/login");
  if (decision.kind === "forbidden") redirect("/no-access");

  if (decision.kind === "unavailable") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
        <section className="w-full max-w-xl rounded-2xl border border-amber-900 bg-slate-900 p-8">
          <p className="text-sm font-semibold uppercase tracking-widest text-amber-300">
            Admin Lite
          </p>
          <h1 className="mt-3 text-2xl font-semibold tracking-tight">
            Admin access check is unavailable
          </h1>
          <p className="mt-3 leading-relaxed text-slate-300">
            Gymtrack could not verify your current Platform Admin access, so no
            organization data was loaded. This is a service problem, not a
            change to your access — please try again shortly.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-4">
            <Link
              href="/admin/organizations"
              className="text-sm font-semibold text-emerald-400 hover:text-emerald-300"
            >
              Retry
            </Link>
            <Link
              href="/"
              className="text-sm font-semibold text-slate-400 hover:text-slate-200"
            >
              Return home
            </Link>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-white sm:px-6">
      <div className="mx-auto w-full max-w-6xl">
        <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
          <div>
            <Link
              href="/admin/organizations"
              className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-400"
            >
              Gymtrack · Admin Lite
            </Link>
            <p className="mt-1 text-sm text-slate-400">Organization onboarding</p>
          </div>
          <nav aria-label="Admin navigation" className="flex items-center gap-4 text-sm">
            <Link className="text-slate-300 hover:text-white" href="/admin/organizations">
              Organizations
            </Link>
            <Link className="text-slate-300 hover:text-white" href="/start">
              Switch workspace
            </Link>
            <form method="POST" action="/logout">
              <button
                type="submit"
                className="rounded-lg border border-slate-700 px-3 py-1.5 font-medium text-slate-200 transition hover:border-slate-500"
              >
                Log out
              </button>
            </form>
          </nav>
        </header>
        {children}
      </div>
    </main>
  );
}