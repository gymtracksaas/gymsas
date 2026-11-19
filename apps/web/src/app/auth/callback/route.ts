import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import {
  CALLBACK_FAILURE_MESSAGE,
  CALLBACK_FAILURE_STATUS,
  callbackFailureHtml,
  decideCallbackOutcome,
  readCallbackCode,
  type CallbackCookieWrite,
  type CallbackOutcome,
} from "@/lib/auth/callback-flow";
import { AUTH_ENTRY_PATH } from "@/lib/auth/auth-flow";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import {
  createServerSupabaseClient,
  type SupabaseCookieWrite,
} from "@/lib/supabase/server";

/**
 * GET /auth/callback — authentication callback Route Handler.
 *
 * A Route Handler rather than a page because the job is to consume a one-time
 * PKCE `code`, establish the session, and answer with a redirect. A React page
 * would add a render pass between "session established" and "navigate", and the
 * cookies must be on the redirect response itself to survive the hop.
 *
 * Flow:
 *   1. read `code` (and nothing else) from the query;
 *   2. create the server Supabase client with a capturing cookie adapter;
 *   3. `exchangeCodeForSession(code)`;
 *   4. attach every resulting cookie to the redirect response;
 *   5. redirect to `/start`, the canonical decision route.
 *
 * Hard rules:
 * - The callback URL, its query string, provider `error_description`, and
 *   authorization state are never logged or echoed. Failures render one fixed
 *   generic message.
 * - No `next`/`returnTo` parameter is read, so the endpoint is not an open
 *   redirect and no value — in particular no invitation token — can steer the
 *   destination.
 */
export const dynamic = "force-dynamic";

function applyCookies(
  response: NextResponse,
  writes: CallbackCookieWrite[],
): void {
  for (const write of writes) {
    if (write.options) response.cookies.set(write.name, write.value, write.options);
    else response.cookies.set(write.name, write.value);
  }
}

export async function GET(request: NextRequest) {
  const code = readCallbackCode((name) => request.nextUrl.searchParams.get(name));

  // Captured rather than written straight to the cookie store, so the exact
  // session cookies produced by the exchange are re-applied to the response we
  // return.
  const captured: SupabaseCookieWrite[] = [];

  let outcome: CallbackOutcome;
  try {
    const supabase = await createServerSupabaseClient({
      getAll: () => request.cookies.getAll(),
      setAll: (writes) => {
        captured.push(...writes);
      },
    });

    outcome = await decideCallbackOutcome({
      code,
      exchange: async (exchangeCode) => {
        const { error } = await supabase.auth.exchangeCodeForSession(exchangeCode);
        return { ok: !error, cookieWrites: [] };
      },
    });
  } catch {
    // Missing browser configuration, an unavailable Auth server, or any
    // unexpected failure: same generic answer, nothing disclosed.
    outcome = { kind: "failure", message: CALLBACK_FAILURE_MESSAGE, cookieWrites: [] };
  }

  if (outcome.kind === "redirect") {
    const destination = new URL(AUTH_ENTRY_PATH, request.url);
    const response = NextResponse.redirect(destination);
    applyCookies(response, [...captured, ...outcome.cookieWrites]);
    response.cookies.set(SESSION_REVISION_COOKIE, crypto.randomUUID(), {
      path: "/", sameSite: "lax", secure: request.nextUrl.protocol === "https:",
      httpOnly: false,
    });
    return response;
  }

  const failure = new NextResponse(callbackFailureHtml(outcome.message), {
    status: CALLBACK_FAILURE_STATUS,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // An auth callback must never be cached or indexed.
      "cache-control": "no-store, no-cache, must-revalidate",
      "x-robots-tag": "noindex, nofollow",
      "referrer-policy": "no-referrer",
    },
  });
  applyCookies(failure, [...captured, ...outcome.cookieWrites]);
  return failure;
}
