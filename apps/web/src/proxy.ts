import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { decideProxyRoute } from "@/lib/auth/proxy-routing";
import { buildSessionRedirect } from "@/lib/auth/proxy-response";

// Next 16 Proxy convention (renamed from Middleware): refreshes the Supabase
// session cookies on matching requests and enforces optimistic route guards.
// Full authorization still happens in Server Components / Route Handlers via
// getVerifiedAuth() and in the NestJS API via JWT verification.
//
// Route policy (which paths are protected, which are public, where an
// authenticated visitor on /login goes) lives in `@/lib/auth/proxy-routing` so
// it can be tested without a request context.
export default async function proxy(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    return supabaseResponse;
  }

  const supabase = createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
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

  // Claims-based identity signal: getClaims() verifies the JWT locally
  // against the Auth JWKS instead of round-tripping to the Auth server on
  // every proxied request. Never use getSession() alone for identity.
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;

  const authenticated =
    typeof claims?.sub === "string" && claims.sub.length > 0;

  const decision = decideProxyRoute({
    pathname: request.nextUrl.pathname,
    authenticated,
  });

  if (decision.kind === "redirect") {
    // Redirect while preserving the refreshed Supabase session state: a plain
    // NextResponse.redirect() would drop the cookies written into
    // supabaseResponse during session refresh.
    return buildSessionRedirect(request, supabaseResponse, decision.pathname);
  }

  return supabaseResponse;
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
