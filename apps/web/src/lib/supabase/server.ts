import { createServerClient } from "@supabase/ssr";
import type { CookieOptions } from "@supabase/ssr";
import { cookies } from "next/headers";
import { cache } from "react";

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
  const url = process.env.GYMTRACK_SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL;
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
 *
 * This is the un-memoized resolver. `getVerifiedAuth` below is the entry
 * point callers should use.
 */
async function resolveVerifiedAuth(): Promise<VerifiedAuth | null> {
  const supabase = await createServerSupabaseClient();

  const {
    data: claimsData,
    error: claimsError,
  } = await supabase.auth.getClaims();

  if (claimsError) {
    if (
      claimsError.name === "AuthInvalidJwtError" ||
      claimsError.name === "AuthSessionMissingError" ||
      claimsError.code === "bad_jwt" ||
      claimsError.code === "refresh_token_not_found" ||
      claimsError.code === "refresh_token_already_used" ||
      claimsError.code === "session_expired"
    ) {
      return null;
    }
    throw claimsError;
  }
  if (!claimsData?.claims) {
    return null;
  }

  const { claims } = claimsData;

  const userId = claims.sub;

  if (typeof userId !== "string" || userId.length === 0) {
    return null;
  }

  const { data, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) {
    if (
      sessionError.name === "AuthSessionMissingError" ||
      sessionError.code === "refresh_token_not_found" ||
      sessionError.code === "refresh_token_already_used" ||
      sessionError.code === "session_expired"
    ) return null;
    throw sessionError;
  }
  const { session } = data;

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

/**
 * Request-scoped verified authentication.
 *
 * A single Admin Server Component render issues many outbound API calls, and
 * each one reached the API transport's auth resolver independently. That
 * re-created the Supabase SSR client, re-read `cookies()`, and re-verified the
 * access token once per outbound request, for one identity per render.
 * Wrapping the resolver in React `cache()` collapses that to a single
 * resolution per render.
 *
 * This is memoization only; it does not change what is verified.
 * `resolveVerifiedAuth` still runs `getClaims()` (signature + expiry) before
 * `getSession()`, still trusts `claims.sub` over any session user object, and
 * still returns `null` for every unauthenticated, malformed or missing-token
 * case, so at least one full verification happens per request.
 *
 * Scope is the React Server render, never the process:
 *
 *   - The memo store lives on React's per-request async dispatcher, so it is
 *     discarded with the render. One user's verified token cannot be observed
 *     by another user's request.
 *   - Outside a React Server render there is no dispatcher, so `cache()` is a
 *     direct passthrough. Route Handlers keep resolving on every call exactly
 *     as before, and gain no shared state.
 *
 * `null` is memoized like any other result. That is correct rather than
 * convenient: within one request the identity does not change, so repeated
 * lookups must agree. Callers that need a fresh read after mutating cookies
 * should build a new request (a redirect, or a server action that calls
 * `router.refresh()`), not call this again.
 */
export const getVerifiedAuth = cache(resolveVerifiedAuth);
