import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { after, NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { RETURN_COOKIE, SESSION_TIMEOUT_COOKIE } from "@/lib/auth/session-timeout";

import {
  LOGOUT_REDIRECT_STATUS,
  logoutRedirectDestination,
} from "@/lib/auth/logout-flow";

const REVOCATION_ATTEMPTS = 2;
const REVOCATION_TIMEOUT_MS = 5_000;

type SessionCookie = { name: string; value: string };

async function revokeDeviceSession(url: string, publishableKey: string, sessionCookies: SessionCookie[]): Promise<boolean> {
  const jar = new Map(sessionCookies.map(({ name, value }) => [name, value]));
  const supabase = createServerClient(url, publishableKey, {
    global: {
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(REVOCATION_TIMEOUT_MS) }),
    },
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (updates) => updates.forEach(({ name, value }) => jar.set(name, value)),
    },
  });
  try {
    const { error } = await supabase.auth.signOut({ scope: "local" });
    return !error;
  } catch {
    return false;
  }
}

async function revokeAfterLogout(url: string, publishableKey: string, sessionCookies: SessionCookie[]): Promise<void> {
  for (let attempt = 1; attempt <= REVOCATION_ATTEMPTS; attempt += 1) {
    if (await revokeDeviceSession(url, publishableKey, sessionCookies)) return;
  }
  console.error(JSON.stringify({ event: "gymtrack.web.logout.revocation", outcome: "failed", attempts: REVOCATION_ATTEMPTS }));
}

async function signOutAndRedirect(request: NextRequest) {
  const cookieStore = await cookies();
  const revision = crypto.randomUUID();
  const secure = request.nextUrl.protocol === "https:";
  const revisionOptions = { path: "/", sameSite: "lax" as const, secure, httpOnly: false };
  cookieStore.set(SESSION_REVISION_COOKIE, revision, revisionOptions);
  const response = NextResponse.redirect(logoutRedirectDestination(request.url), LOGOUT_REDIRECT_STATUS);
  response.cookies.set(SESSION_REVISION_COOKIE, revision, revisionOptions);
  cookieStore.set(RETURN_COOKIE, "", { path: "/", maxAge: 0, expires: new Date(0), httpOnly: true, sameSite: "lax", secure });
  cookieStore.set(SESSION_TIMEOUT_COOKIE, "", { path: "/", maxAge: 0, expires: new Date(0), httpOnly: true, sameSite: "lax", secure });
  response.cookies.set(RETURN_COOKIE, "", { path: "/", maxAge: 0, expires: new Date(0), httpOnly: true, sameSite: "lax", secure });
  response.cookies.set(SESSION_TIMEOUT_COOKIE, "", { path: "/", maxAge: 0, expires: new Date(0), httpOnly: true, sameSite: "lax", secure });

  const sessionCookies = request.cookies.getAll()
    .filter(({ name }) => name.startsWith("sb-"))
    .map(({ name, value }) => ({ name, value }));
  const clearOptions = { path: "/", maxAge: 0, expires: new Date(0), sameSite: "lax" as const, secure };
  for (const { name } of sessionCookies) {
    cookieStore.set(name, "", clearOptions);
    response.cookies.set(name, "", clearOptions);
  }

  const url = process.env.GYMTRACK_SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (url && publishableKey && sessionCookies.length > 0) {
    after(() => revokeAfterLogout(url, publishableKey, sessionCookies));
  }
  return response;
}

export async function GET(request: NextRequest) {
  return signOutAndRedirect(request);
}

export async function POST(request: NextRequest) {
  return signOutAndRedirect(request);
}
