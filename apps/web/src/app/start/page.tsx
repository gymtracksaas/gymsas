import { getMeContext } from "@/lib/api/me-context";
import { toStartRoutingContext } from "@/lib/auth/start-routing";
import StartRouter from "./start-router";

/**
 * Canonical post-authentication decision route (GYM-31).
 *
 * Server component. It resolves the verified access context and passes down a
 * deliberately minimal projection — a status, a boolean, and a count — via
 * `StartRouter`. No organization name, id, or email crosses into client props,
 * and no invitation token can: pending invitation state is browser-only and is
 * read by the client component, never by this server component.
 *
 * `force-dynamic` because the result depends on the request-scoped Supabase
 * session and must never be cached or prerendered.
 */
export const dynamic = "force-dynamic";

export default async function StartPage() {
  const context = toStartRoutingContext(await getMeContext());
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
      <div className="w-full max-w-xl">
        <p className="mb-4 text-sm font-semibold uppercase tracking-widest text-emerald-400">
          Gymtrack Space
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">Choosing your workspace</h1>
        <StartRouter context={context} />
      </div>
    </main>
  );
}
