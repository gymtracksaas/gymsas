import { NextResponse } from "next/server";
import type { NextRequest, NextResponse as NextResponseType } from "next/server";

import { planProxyRedirect } from "@/lib/auth/proxy-routing";

export function buildSessionRedirect(
  source: { nextUrl: NextRequest["nextUrl"]; method?: string; headers?: Pick<Headers, "has"> },
  session: NextResponseType,
  pathname: string,
): NextResponseType {
  const plan = planProxyRedirect({
    requestUrl: new URL(source.nextUrl.href),
    pathname,
    sessionCookies: session.cookies.getAll().map(({ name, value }) => ({ name, value })),
    sessionHeaders: (name) => session.headers.get(name),
  });

  const redirect = source.method === "POST" && source.headers?.has("next-action")
    ? new NextResponse(null, { status: 303, headers: { "x-action-redirect": `${plan.url.href};replace` } })
    : NextResponse.redirect(plan.url, source.method === "POST" ? 303 : 307);
  for (const cookie of session.cookies.getAll()) {
    redirect.cookies.set(cookie.name, cookie.value, cookie);
  }
  for (const [name, value] of Object.entries(plan.headers)) {
    redirect.headers.set(name, value);
  }
  return redirect;
}
