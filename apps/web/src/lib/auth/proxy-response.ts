import { NextResponse } from "next/server";
import type { NextRequest, NextResponse as NextResponseType } from "next/server";

import { planProxyRedirect } from "@/lib/auth/proxy-routing";

/**
 * Thin adapter that applies a `planProxyRedirect` to a real `NextResponse`.
 *
 * The decision rules live in `@/lib/auth/proxy-routing` as pure data so the
 * session-preservation rule (refreshed Supabase cookies must survive the hop)
 * can be unit-tested without a Next.js request context.
 */
export function buildSessionRedirect(
  source: { nextUrl: NextRequest["nextUrl"] },
  session: NextResponseType,
  pathname: string,
): NextResponseType {
  const plan = planProxyRedirect({
    requestUrl: new URL(source.nextUrl.href),
    pathname,
    sessionCookies: session.cookies.getAll().map(({ name, value }) => ({ name, value })),
    sessionHeaders: (name) => session.headers.get(name),
  });

  const redirect = NextResponse.redirect(plan.url);
  for (const cookie of session.cookies.getAll()) {
    // Preserve the original cookie attributes (path, httpOnly, sameSite, …).
    redirect.cookies.set(cookie.name, cookie.value, cookie);
  }
  for (const [name, value] of Object.entries(plan.headers)) {
    redirect.headers.set(name, value);
  }
  return redirect;
}
