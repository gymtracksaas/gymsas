import Link from "next/link";
import { redirect } from "next/navigation";

import { getMeContext } from "@/lib/api/me-context";

/**
 * Shown to authenticated users with no staff membership in any
 * organization. This is an access-scope state, not an auth failure: the
 * visitor is signed in, they simply are not staff anywhere yet.
 */
export const dynamic = "force-dynamic";

export default async function NoAccessPage() {
  const result = await getMeContext();

  if (!result.ok) {
    if (result.reason === "unauthenticated") redirect("/login");
    if (result.reason === "unavailable") {
      return (
        <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
          <div className="w-full max-w-xl">
            <h1 className="text-2xl font-semibold tracking-tight">
              Access check is temporarily unavailable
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
    // "forbidden" agrees with this page: no usable staff access.
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
      <div className="w-full max-w-xl">
        <p className="mb-4 text-sm font-semibold uppercase tracking-widest text-emerald-400">
          Gymtrack Space
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">No staff access yet</h1>
        <p className="mt-3 leading-relaxed text-slate-300">
          You are signed in, but your account is not linked as staff to any
          organization. Ask an organization owner to invite you, then return
          here.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <Link
            href="/"
            className="rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            Back to home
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
