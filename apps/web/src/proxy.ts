import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const PROTECTED_PREFIXES = [
  "/dashboard",
  "/select-organization",
  "/no-access",
  "/no-sites",
];

function isProtectedPath(pathname: string) {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

// Redirect while preserving the refreshed Supabase session state: a plain
// NextResponse.redirect() would drop cookies (and session headers) written
// into supabaseResponse during session refresh, losing rotated auth cookies
// across /login -> /dashboard and protected -> /login hops. Only safe,
// session-scoped headers are copied — never hop-by-hop headers.
function redirectWithSession(
  request: NextRequest,
  supabaseResponse: NextResponse,
  pathname: string,
) {
  const redirectUrl = request.nextUrl.clone();
  redirectUrl.pathname = pathname;
  const redirect = NextResponse.redirect(redirectUrl);
  for (const cookie of supabaseResponse.cookies.getAll()) {
    redirect.cookies.set(cookie.name, cookie.value, cookie);
  }
  for (const header of ["cache-control", "expires", "pragma"] as const) {
    const value = supabaseResponse.headers.get(header);
    if (value !== null) {
      redirect.headers.set(header, value);
    }
  }
  return redirect;
}

// Next 16 Proxy convention (renamed from Middleware): refreshes the Supabase
// session cookies on matching requests and enforces optimistic route guards.
// Full authorization still happens in Server Components / Route Handlers via
// getVerifiedAuth() and in the NestJS API via JWT verification.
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

  const { pathname } = request.nextUrl;

  // Authenticated users never stay on /login: send them to the role shell
  // entry point. Only redirect when authenticated to avoid loops.
  if (authenticated && pathname === "/login") {
    return redirectWithSession(request, supabaseResponse, "/dashboard");
  }

  // Unauthenticated requests to protected areas go to /login.
  // Only redirect when unauthenticated to avoid loops.
  if (!authenticated && isProtectedPath(pathname)) {
    return redirectWithSession(request, supabaseResponse, "/login");
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/select-organization/:path*",
    "/no-access/:path*",
    "/no-sites/:path*",
    "/login",
  ],
};
