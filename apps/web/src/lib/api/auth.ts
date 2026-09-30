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
}

/**
 * Resolve verified auth for the current request.
 * Never throws: returns `{ user: null, accessToken: null }` when the
 * server helper reports no session or the token is missing.
 */
export async function getRequestAuth(): Promise<VerifiedAuth> {
  const unauthenticated: VerifiedAuth = { user: null, accessToken: null };
  try {
    const auth = await getVerifiedAuth();
    if (!auth) return unauthenticated;
    if (
      typeof auth.userId !== "string" ||
      auth.userId.length === 0 ||
      typeof auth.accessToken !== "string" ||
      auth.accessToken.length === 0
    ) {
      return unauthenticated;
    }
    return {
      user: {
        id: auth.userId,
        email: typeof auth.email === "string" ? auth.email : null,
      },
      accessToken: auth.accessToken,
    };
  } catch {
    return unauthenticated;
  }
}
