import Link from "next/link";
import { redirect } from "next/navigation";

import { getMeContext } from "@/lib/api/me-context";

/**
 * Owner / manager application shell (Wave 1).
 *
 * Server component; the `?organization=` query value is never trusted on
 * its own — it is validated against the request-scoped `/v1/me/context`
 * result on every request. No analytics, memberships, or payments here.
 */
export const dynamic = "force-dynamic";

interface DashboardSearchParams {
  organization?: string | string[];
}

function roleLabel(role: "owner" | "manager"): string {
  return role === "owner" ? "Owner" : "Manager";
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  const result = await getMeContext();

  if (!result.ok) {
    if (result.reason === "unauthenticated") redirect("/login");
    if (result.reason === "forbidden") redirect("/no-access");
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
        <div className="w-full max-w-xl">
          <h1 className="text-2xl font-semibold tracking-tight">
            Dashboard is temporarily unavailable
          </h1>
          <p className="mt-3 leading-relaxed text-slate-300">
            We could not reach the Gymtrack service. Your access has not
            changed — please try again in a moment.
          </p>
          <div className="mt-6 flex flex-wrap gap-4">
            <Link href="/" className="text-sm font-semibold text-emerald-400 hover:text-emerald-300">
              Back to home
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const organizations = result.context.organizations;
  if (organizations.length === 0) redirect("/no-access");

  let organization = organizations.length === 1 ? organizations[0] : null;
  if (organizations.length > 1) {
    const params = await searchParams;
    const requested = Array.isArray(params.organization)
      ? params.organization[0]
      : params.organization;
    organization = organizations.find((org) => org.id === requested) ?? null;
    if (!organization) redirect("/select-organization");
  }

  if (!organization) redirect("/select-organization");

  const activeSites = organization.sites.filter((site) => site.isActive);
  // Managers act only through active site assignments; owners keep the
  // shell even with no sites yet.
  if (organization.role === "manager" && activeSites.length === 0) {
    redirect("/no-sites");
  }

  return (
    <main className="min-h-screen bg-slate-950 px-6 py-10 text-white">
      <div className="mx-auto w-full max-w-3xl">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-6">
          <div>
            <p className="text-sm font-semibold uppercase tracking-widest text-emerald-400">
              Dashboard
            </p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight">
              {organization.name}
            </h1>
            <p className="mt-2 text-sm text-slate-300">
              Signed in as{" "}
              <span className="font-semibold text-white">
                {roleLabel(organization.role)}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-3">
            {organizations.length > 1 ? (
              <Link
                href="/select-organization"
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-500 hover:text-white"
              >
                Switch organization
              </Link>
            ) : null}
            {/* POST target provided by Agent 3 (feat/auth-wave1-web-supabase). */}
            <form method="POST" action="/logout">
              <button
                type="submit"
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-500 hover:text-white"
              >
                Log out
              </button>
            </form>
          </div>
        </header>

        <section aria-labelledby="sites-heading" className="mt-8">
          <h2 id="sites-heading" className="text-lg font-semibold">
            Sites
          </h2>
          {activeSites.length === 0 ? (
            <p className="mt-3 leading-relaxed text-slate-300">
              No active sites in this organization yet.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {activeSites.map((site) => (
                <li
                  key={site.id}
                  className="rounded-lg border border-slate-800 bg-slate-900 px-4 py-3"
                >
                  <span className="font-medium">{site.name}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
