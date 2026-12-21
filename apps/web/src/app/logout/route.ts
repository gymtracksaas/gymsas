import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { RETURN_COOKIE, SESSION_TIMEOUT_COOKIE } from "@/lib/auth/session-timeout";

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
  cookieStore.set(SESSION_REVISION_COOKIE, crypto.randomUUID(), {
    path: "/", sameSite: "lax", secure: request.nextUrl.protocol === "https:",
    httpOnly: false,
  });
  cookieStore.set(RETURN_COOKIE, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax" });
  cookieStore.set(SESSION_TIMEOUT_COOKIE, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax" });
  const redirectUrl = logoutRedirectDestination(request.url);
  const url = process.env.GYMTRACK_SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !publishableKey) {
    return NextResponse.redirect(
      redirectUrl,
      LOGOUT_REDIRECT_STATUS,
    );
  }

  const supabase = createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value, options }) => {
          cookieStore.set(name, value, options);
        });
      },
    },
  });

  await supabase.auth.signOut();

  return NextResponse.redirect(
    redirectUrl,
    LOGOUT_REDIRECT_STATUS,
  );
}

export async function GET(request: NextRequest) {
  return signOutAndRedirect(request);
}

export async function POST(request: NextRequest) {
  return signOutAndRedirect(request);
}
