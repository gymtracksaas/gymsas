import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { decideProxyRoute, isTransientProxyAuthError } from "@/lib/auth/proxy-routing";
import { buildSessionRedirect } from "@/lib/auth/proxy-response";
import { coalescedJwksFetch } from "@/lib/supabase/jwks-fetch";
import { cookiesUnchanged, withSignedTokenExpiry } from "@/lib/supabase/token-expiry-fetch";

// Next 16 Proxy convention (renamed from Middleware): refreshes the Supabase
// session cookies on matching requests and enforces optimistic route guards.
// Full authorization still happens in Server Components / Route Handlers via
// getVerifiedAuth() and in the NestJS API via JWT verification.
//
// Route policy (which paths are protected, which are public, where an
// authenticated visitor on /login goes) lives in `@/lib/auth/proxy-routing` so
// it can be tested without a request context.
const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1:\d+$/;
const RUNTIME_SUPABASE_COOKIE = "gymtrack_runtime_supabase_url";

export default async function proxy(request: NextRequest) {
  const requestId = (process.env.GYMTRACK_TRACE_SIGNING_KEY?.trim().length ?? 0) >= 32
    ? crypto.randomUUID()
    : undefined;
  if (requestId) request.headers.set("x-gymtrack-web-id", requestId);
  let supabaseResponse = NextResponse.next({ request });

  const runtimeSupabaseUrl = process.env.GYMTRACK_SUPABASE_URL?.trim();
  const loopbackOverride = runtimeSupabaseUrl && LOOPBACK_ORIGIN.test(runtimeSupabaseUrl) ? runtimeSupabaseUrl : undefined;
  const applyLoopbackCookie = (response: NextResponse) => {
    if (
      loopbackOverride &&
      loopbackOverride !== process.env.NEXT_PUBLIC_SUPABASE_URL &&
      request.method === "GET" &&
      request.cookies.get(RUNTIME_SUPABASE_COOKIE)?.value !== loopbackOverride
    ) {
      response.cookies.set(RUNTIME_SUPABASE_COOKIE, loopbackOverride, { path: "/", sameSite: "lax", httpOnly: false });
    }
    if (requestId) response.headers.set("x-gymtrack-web-id", requestId);
    return response;
  };

  const url = loopbackOverride || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    return applyLoopbackCookie(supabaseResponse);
  }

  const supabase = createServerClient(url, publishableKey, {
    global: { fetch: withSignedTokenExpiry(coalescedJwksFetch, () => request.cookies.getAll()) },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        if (cookiesUnchanged(request.cookies.getAll(), cookiesToSet)) return;
        cookiesToSet.forEach(({ name, value }) => {
          request.cookies.set(name, value);
        });
        supabaseResponse = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => {
          supabaseResponse.cookies.set(name, value, options);
        });
      },
    },
  });

  let authenticated = false;
  let authUnavailable = false;
  try {
    const { data, error } = await supabase.auth.getClaims();
    if (error && isTransientProxyAuthError(error)) {
      authUnavailable = true;
    } else {
      const claims = data?.claims;
      authenticated = typeof claims?.sub === "string" && claims.sub.length > 0;
    }
  } catch {
    authUnavailable = true;
  }

  const decision = decideProxyRoute({
    pathname: request.nextUrl.pathname,
    authenticated,
    reauthenticate: request.nextUrl.searchParams.get("reauth") === "1",
    authUnavailable,
  });

  if (decision.kind === "redirect") {
    return applyLoopbackCookie(buildSessionRedirect(request, supabaseResponse, decision.pathname));
  }

  return applyLoopbackCookie(supabaseResponse);
}

/**
 * `matcher` must be a literal array of static strings: Next.js parses it at
 * build time and cannot follow a spread of an imported constant. The values are
 * asserted to equal `PROXY_MATCHER` in `proxy-routing.test.mjs`, so the two
 * copies cannot drift.
 */
export const config = {
  matcher: [
    "/start/:path*",
    "/dashboard/:path*",
    // `/admin` is here only for the optimistic authentication hop and Supabase
    // session refresh. Platform Admin authorization is NOT a proxy concern: it
    // happens in `app/admin/layout.tsx` from the canonical `getMeContext()`.
    "/admin/:path*",
    "/select-organization/:path*",
    "/no-access/:path*",
    "/no-sites/:path*",
    "/onboarding/first-site/:path*",
    "/login",
    "/signup",
    "/auth/callback",
    // Kept in the matcher so the Supabase session is refreshed for the invite
    // page and its POST relays too, even though nothing is redirected.
    "/invite/:path*",
  ],
};
