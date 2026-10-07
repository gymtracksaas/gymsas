import { createServerClient } from "@supabase/ssr";
import type { CookieOptions } from "@supabase/ssr";
import { cookies } from "next/headers";

export interface VerifiedAuth {
  userId: string;
  email?: string;
  accessToken: string;
}

export interface SupabaseCookieWrite {
  name: string;
  value: string;
  options: CookieOptions;
}

/**
 * Cookie bridge for the SSR client.
 *
 * The default reads and writes the request-scoped `cookies()` store, which works
 * for Server Components and Route Handlers. The auth callback instead supplies a
 * capturing adapter so the freshly issued session cookies can be attached to the
 * redirect response it is about to return — a redirect built independently of
 * the cookie store cannot be relied upon to inherit them.
 */
export interface SupabaseCookieAdapter {
  getAll(): { name: string; value: string }[];
  setAll(writes: SupabaseCookieWrite[]): void;
}

function getPublicEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.",
    );
  }
  return { url, publishableKey };
}

export async function createServerSupabaseClient(adapter?: SupabaseCookieAdapter) {
  const { url, publishableKey } = getPublicEnv();
  const cookieStore = await cookies();
  const cookiesAdapter: SupabaseCookieAdapter = adapter ?? {
    getAll() {
      return cookieStore.getAll();
    },
    setAll(cookiesToSet) {
      try {
        cookiesToSet.forEach(({ name, value, options }) => {
          cookieStore.set(name, value, options);
        });
      } catch {
        // Called from a Server Component where cookies are read-only.
        // Session refresh is handled by src/proxy.ts instead.
      }
    },
  };
  return createServerClient(url, publishableKey, { cookies: cookiesAdapter });
}

/**
 * Resolve the verified request identity and the raw bearer token.
 *
 * `getClaims()` verifies the access-token signature and expiry. With
 * asymmetric JWT signing keys this can use the cached JWKS instead of making
 * the Auth-server round trip performed by `getUser()`.
 *
 * `getSession()` is used only after that verification to obtain the raw access
 * token forwarded to the NestJS API. The session's embedded user object is
 * never trusted for identity.
 */
export async function getVerifiedAuth(): Promise<VerifiedAuth | null> {
  const supabase = await createServerSupabaseClient();

  const {
    data: claimsData,
    error: claimsError,
  } = await supabase.auth.getClaims();

  if (claimsError || !claimsData?.claims) {
    return null;
  }

  const { claims } = claimsData;

  const userId = claims.sub;

  if (typeof userId !== "string" || userId.length === 0) {
    return null;
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session?.access_token) {
    return null;
  }

  const email =
    typeof claims.email === "string" &&
    claims.email.length > 0
      ? claims.email
      : undefined;

  return {
    userId,
    ...(email ? { email } : {}),
    accessToken: session.access_token,
  };
}