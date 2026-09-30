/**
 * Auth adapter for the Wave 1 web role shell.
 *
 * INTEGRATION (Agent 3 helper + Agent 5 shell, reconciled on the
 * feat/auth-role-dashboard-wave1 integration branch):
 * Agent 3's `@/lib/supabase/server` exports an async `getVerifiedAuth()`
 * resolving to the FLAT shape `{ userId, email?, accessToken } | null`.
 * An earlier shell draft assumed a nested `{ user: { id, email },
 * accessToken }` shape. This adapter accepts BOTH: flat preferred,
 * nested tolerated — so either side's shape resolves to a verified user
 * instead of degrading to "unauthenticated". Do NOT create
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
 * Normalize Agent 3's flat `{ userId, email?, accessToken }` shape into the
 * `{ user: { id, email }, accessToken }` form used downstream.
 */
function normalizeFlatAuth(raw: unknown): VerifiedAuth | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as {
    userId?: unknown;
    email?: unknown;
    accessToken?: unknown;
  };
  if (typeof candidate.userId !== "string" || candidate.userId.length === 0) {
    return null;
  }
  const token = candidate.accessToken;
  return {
    user: {
      id: candidate.userId,
      email: typeof candidate.email === "string" ? candidate.email : null,
    },
    accessToken: typeof token === "string" && token.length > 0 ? token : null,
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
    // Preferred: Agent 3 flat shape { userId, email?, accessToken }.
    const flat = normalizeFlatAuth(auth);
    if (flat) {
      if (!flat.user || !flat.accessToken) return unauthenticated;
      return flat;
    }
    // Tolerated: nested { user: { id, email }, accessToken } variant.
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
