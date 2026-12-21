import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";

import {
  LOGOUT_REDIRECT_STATUS,
  logoutRedirectDestination,
} from "@/lib/auth/logout-flow";

// Server-side sign-out: clears the Supabase session cookies, then returns to
// the public homepage.
//
// Deferred hardening note: this revokes the local session/refresh token but
// does not attempt immediate JWT invalidation. Outstanding access tokens
// remain bearer-valid until their short expiry; the NestJS API verifies
// signature/expiry per request, which bounds the window.
async function signOutAndRedirect(request: NextRequest) {
  const cookieStore = await cookies();
  const revision = crypto.randomUUID();
  const secure = request.nextUrl.protocol === "https:";
  const revisionOptions = { path: "/", sameSite: "lax" as const, secure, httpOnly: false };
  cookieStore.set(SESSION_REVISION_COOKIE, revision, revisionOptions);
  const redirectUrl = logoutRedirectDestination(request.url);
  const response = NextResponse.redirect(redirectUrl, LOGOUT_REDIRECT_STATUS);
  response.cookies.set(SESSION_REVISION_COOKIE, revision, revisionOptions);

  const authCookieNames = new Set(
    request.cookies.getAll().map((cookie) => cookie.name).filter((name) => name.startsWith("sb-")),
  );
  const url = process.env.GYMTRACK_SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (url && publishableKey) {
    const supabase = createServerClient(url, publishableKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            authCookieNames.add(name);
            cookieStore.set(name, value, options);
          });
        },
      },
    });
    await supabase.auth.signOut().catch(() => undefined);
  }

  const clearOptions = { path: "/", maxAge: 0, sameSite: "lax" as const, secure };
  for (const name of authCookieNames) {
    cookieStore.set(name, "", clearOptions);
    response.cookies.set(name, "", clearOptions);
  }

  return response;
}

export async function GET(request: NextRequest) {
  return signOutAndRedirect(request);
}

export async function POST(request: NextRequest) {
  return signOutAndRedirect(request);
}
