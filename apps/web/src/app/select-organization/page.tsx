import Link from "next/link";
import { redirect } from "next/navigation";

import { getMeContext } from "@/lib/api/me-context";

/**
 * Organization picker. Lists only the organizations from the
 * request-scoped `/v1/me/context` result; selection happens by linking to
 * `/dashboard?organization=<id>`, which the dashboard re-validates.
 */
export const dynamic = "force-dynamic";

export default async function SelectOrganizationPage() {
  const result = await getMeContext();

  if (!result.ok) {
    if (result.reason === "unauthenticated") redirect("/login");
    if (result.reason === "forbidden") redirect("/no-access");
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
        <div className="w-full max-w-xl">
          <h1 className="text-2xl font-semibold tracking-tight">
            Organizations are temporarily unavailable
          </h1>
          <p className="mt-3 leading-relaxed text-slate-300">
            We could not reach the Gymtrack service. Your access has not
            changed — please try again in a moment.
          </p>
          <div className="mt-6">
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
  // A single organization is auto-selected by the dashboard.
  if (organizations.length === 1) redirect("/dashboard");

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
      <div className="w-full max-w-xl">
        <p className="mb-4 text-sm font-semibold uppercase tracking-widest text-emerald-400">
          Gymtrack Space
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">
          Choose an organization
        </h1>
        <p className="mt-3 leading-relaxed text-slate-300">
          You are staff in more than one organization. Pick where to continue.
        </p>
        <ul className="mt-6 space-y-3">
          {organizations.map((org) => (
            <li key={org.id}>
              <Link
                href={`/dashboard?organization=${encodeURIComponent(org.id)}`}
                className="block rounded-lg border border-slate-800 bg-slate-900 px-4 py-3 transition hover:border-slate-600"
              >
                <span className="font-medium">{org.name}</span>
                <span className="ml-3 text-sm text-slate-400">
                  {org.role === "owner" ? "Owner" : "Manager"}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <div className="mt-6">
          <Link href="/" className="text-sm font-semibold text-emerald-400 hover:text-emerald-300">
            Back to home
          </Link>
        </div>
      </div>
    </main>
  );
}
