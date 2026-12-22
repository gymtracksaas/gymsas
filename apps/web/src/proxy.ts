import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { decideProxyRoute, isTransientProxyAuthError } from "@/lib/auth/proxy-routing";
import { buildSessionRedirect } from "@/lib/auth/proxy-response";
import { coalescedJwksFetch } from "@/lib/supabase/jwks-fetch";
import { sessionReturnPath } from "@/lib/auth/session-return";
import { RETURN_COOKIE, signReturn, verifyReturn, decodeSessionTimeout, encodeSessionTimeout, SESSION_COOKIE_RETENTION_SECONDS, SESSION_TIMEOUT_COOKIE, sessionTimeoutExpired } from "@/lib/auth/session-timeout";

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
    global: { fetch: coalescedJwksFetch },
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

  let authenticated = false;
  let authUnavailable = false;
  let claims: Record<string, unknown> | undefined;
  try {
    const { data, error } = await supabase.auth.getClaims();
    if (error && isTransientProxyAuthError(error)) {
      authUnavailable = true;
    } else {
      claims = data?.claims as Record<string, unknown> | undefined;
      authenticated = typeof claims?.sub === "string" && claims.sub.length > 0;
    }
  } catch {
    authUnavailable = true;
  }

  const sessionId = typeof claims?.session_id === "string" ? claims.session_id : null;
  const timeoutCookie = request.cookies.get(SESSION_TIMEOUT_COOKIE)?.value;
  const signedTimeout = decodeSessionTimeout(timeoutCookie);
  const { pathname, search, searchParams } = request.nextUrl;
  const login = pathname === "/login" && searchParams.get("reauth") === "1";
  const resume = sessionReturnPath(login ? searchParams.get("resume") : pathname + search);
  const claimsSub = typeof claims?.sub === "string" ? claims.sub : null;
  const remember = (response: NextResponse) => {
    if (resume && claimsSub && signedTimeout?.sessionId === sessionId) {
      response.cookies.set(RETURN_COOKIE, signReturn(claimsSub, resume), {
        path: "/", httpOnly: true, sameSite: "lax", secure: request.nextUrl.protocol === "https:", maxAge: 600,
      });
      response.headers.set("cache-control", "private, no-store");
    }
  };
  if (authenticated && sessionId && (!timeoutCookie || (signedTimeout && signedTimeout.sessionId !== sessionId))) {
    supabaseResponse.cookies.set(SESSION_TIMEOUT_COOKIE, encodeSessionTimeout({ sessionId, startedAt: Date.now(), lastActivityAt: Date.now() }), {
      path: "/", httpOnly: true, sameSite: "lax", secure: request.nextUrl.protocol === "https:", maxAge: SESSION_COOKIE_RETENTION_SECONDS,
    });
  } else if (authenticated && sessionId && (!signedTimeout || sessionTimeoutExpired(signedTimeout, sessionId))) {
    try {
      await supabase.auth.signOut({ scope: "local" });
    } catch {
      for (const cookie of request.cookies.getAll()) {
        if (cookie.name.startsWith("sb-")) supabaseResponse.cookies.set(cookie.name, "", { path: "/", maxAge: 0 });
      }
    }
    supabaseResponse.cookies.set(SESSION_TIMEOUT_COOKIE, "", { path: "/", maxAge: 0 });
    remember(supabaseResponse);
    return applyLoopbackCookie(buildSessionRedirect(request, supabaseResponse, "/login"));
  }

  if (login) remember(supabaseResponse);
  const pending = request.cookies.get(RETURN_COOKIE)?.value;
  if (pending && claimsSub && (pathname === "/start" || (pathname === "/dashboard" && searchParams.get("entry") === "login"))) {
    supabaseResponse.cookies.delete(RETURN_COOKIE);
    const target = sessionReturnPath(verifyReturn(claimsSub, pending));
    if (target && pathname === "/dashboard" && request.method === "GET") {
      const destination = new URL(target, request.url);
      const redirect = buildSessionRedirect(request, supabaseResponse, destination.pathname);
      redirect.headers.set("location", destination.href);
      redirect.headers.set("cache-control", "private, no-store");
      return applyLoopbackCookie(redirect);
    }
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
