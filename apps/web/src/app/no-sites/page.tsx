import Link from "next/link";
import { redirect } from "next/navigation";

import { getMeContext } from "@/lib/api/me-context";

/**
 * Shown to managers whose membership has no active site assignments.
 * They are authenticated staff, but there is no site scope to operate in.
 */
export const dynamic = "force-dynamic";

export default async function NoSitesPage() {
  const result = await getMeContext();

  if (!result.ok) {
    if (result.reason === "unauthenticated") redirect("/login");
    if (result.reason === "forbidden") redirect("/no-access");
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
        <div className="w-full max-w-xl">
          <h1 className="text-2xl font-semibold tracking-tight">
            Site check is temporarily unavailable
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

  if (result.context.organizations.length === 0) redirect("/no-access");

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
      <div className="w-full max-w-xl">
        <p className="mb-4 text-sm font-semibold uppercase tracking-widest text-emerald-400">
          Gymtrack Space
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">No sites assigned</h1>
        <p className="mt-3 leading-relaxed text-slate-300">
          You are signed in as a manager, but none of your organizations has
          an active site assigned to you. Ask an owner to assign you to a
          site, then try again.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <Link
            href="/select-organization"
            className="rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            Choose organization
          </Link>
          {/* POST target provided by Agent 3 (feat/auth-wave1-web-supabase). */}
          <form method="POST" action="/logout">
            <button
              type="submit"
              className="rounded-lg border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-200 transition hover:border-slate-500 hover:text-white"
            >
              Log out
            </button>
          </form>
        </div>
      </div>
    </main>
  );
}
