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

  const pendingClears = new Map<string, { value: string; options?: Parameters<typeof response.cookies.set>[2] }>();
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
            pendingClears.set(name, { value, options });
            cookieStore.set(name, value, options);
          });
        },
      },
    });
    try {
      await supabase.auth.signOut();
    } catch {
      pendingClears.clear();
    }
  }

  for (const [name, entry] of pendingClears) {
    response.cookies.set(name, entry.value, entry.options);
  }
  for (const cookie of request.cookies.getAll()) {
    if (cookie.name.startsWith("sb-") && !pendingClears.has(cookie.name)) {
      const clearOptions = { path: "/", maxAge: 0, sameSite: "lax" as const, secure };
      cookieStore.set(cookie.name, "", clearOptions);
      response.cookies.set(cookie.name, "", clearOptions);
    }
  }

  return response;
}

export async function GET(request: NextRequest) {
  return signOutAndRedirect(request);
}

export async function POST(request: NextRequest) {
  return signOutAndRedirect(request);
}
