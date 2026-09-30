/**
 * Auth adapter for the Wave 1 web role shell.
 *
 * INTEGRATION ASSUMPTION (Agent 3 — feat/auth-wave1-web-supabase):
 * Agent 3 provides `@/lib/supabase/server` exporting an async
 * `getVerifiedAuth()` helper that verifies the request session
 * server-side and resolves to `{ user, accessToken }`, where `user` is
 * null when no valid session exists.
 *
 * This adapter keeps `tsc` green in this worktree before that helper
 * lands: the helper module is loaded via a guarded dynamic import and
 * any failure (module missing, helper throwing) degrades to
 * "unauthenticated" instead of crashing the request. Do NOT create
 * `lib/supabase/**` files here — that directory is owned by Agent 3.
 */

export interface VerifiedAuthUser {
  id: string;
  email: string | null;
}

export interface VerifiedAuth {
  user: VerifiedAuthUser | null;
  accessToken: string | null;
}

function normalizeUser(raw: unknown): VerifiedAuthUser | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as { id?: unknown; email?: unknown };
  if (typeof candidate.id !== "string" || candidate.id.length === 0) return null;
  return {
    id: candidate.id,
    email: typeof candidate.email === "string" ? candidate.email : null,
  };
}

/**
 * Resolve verified auth for the current request.
 * Never throws: returns `{ user: null, accessToken: null }` when the
 * Agent 3 helper is unavailable or reports no session.
 */
export async function getRequestAuth(): Promise<VerifiedAuth> {
  const unauthenticated: VerifiedAuth = { user: null, accessToken: null };
  try {
    // Guarded dynamic import so a missing Agent 3 helper degrades to
    // "unauthenticated" at request time instead of failing the build
    // graph statically. Reconcile with the helper's real export shape
    // at integration if it differs from `{ user, accessToken }`.
    // NOTE: `@ts-ignore` (not `@ts-expect-error`) is intentional: it stays
    // silent once the helper exists, so integration does not trip `tsc`.
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore — `@/lib/supabase/server` is provided by Agent 3 at integration.
    const mod = await import("@/lib/supabase/server");
    if (!mod || typeof mod.getVerifiedAuth !== "function") {
      return unauthenticated;
    }
    const auth = await mod.getVerifiedAuth();
    if (!auth || typeof auth !== "object") return unauthenticated;
    const user = normalizeUser((auth as { user?: unknown }).user);
    const token = (auth as { accessToken?: unknown }).accessToken;
    return {
      user,
      accessToken: typeof token === "string" && token.length > 0 ? token : null,
    };
  } catch {
    return unauthenticated;
  }
}
