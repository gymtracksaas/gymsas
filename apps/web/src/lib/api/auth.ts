/**
 * Auth adapter for the Wave 1 web role shell.
 *
 * Bridges Agent 3's server helper `getVerifiedAuth()` (flat shape
 * `{ userId, email?, accessToken } | null`) to the `{ user, accessToken }`
 * form consumed by the API client. The helper module is guaranteed present
 * in the integrated branch, so this uses a normal static import.
 */

import { getVerifiedAuth } from "@/lib/supabase/server";

export interface VerifiedAuthUser {
  id: string;
  email: string | null;
}

export interface VerifiedAuth {
  user: VerifiedAuthUser | null;
  accessToken: string | null;
  failure?: "unavailable";
}

/**
 * Resolve verified auth for the current request.
 * Never throws. A missing/invalid session is unauthenticated; an unexpected
 * resolver failure remains unavailable so callers do not report a false
 * signed-out state.
 */
export async function getRequestAuth(): Promise<VerifiedAuth> {
  return resolveRequestAuth(getVerifiedAuth);
}

export async function resolveRequestAuth(
  resolve: typeof getVerifiedAuth,
): Promise<VerifiedAuth> {
  try {
    const auth = await resolve();
    if (!auth) return { user: null, accessToken: null };
    if (
      typeof auth.userId !== "string" ||
      auth.userId.length === 0 ||
      typeof auth.accessToken !== "string" ||
      auth.accessToken.length === 0
    ) {
      return { user: null, accessToken: null };
    }
    return {
      user: {
        id: auth.userId,
        email: typeof auth.email === "string" ? auth.email : null,
      },
      accessToken: auth.accessToken,
    };
  } catch {
    return { user: null, accessToken: null, failure: "unavailable" };
  }
}
