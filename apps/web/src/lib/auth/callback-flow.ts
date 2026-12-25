/**
 * Pure decision for the authentication callback.
 *
 * `/auth/callback` is a Route Handler, not a page: it must read the request
 * query, exchange the one-time PKCE code for a session, write the resulting
 * Supabase cookies, and answer with a redirect. The decision logic is extracted
 * here so it can be tested without Supabase, without a network, and without a
 * Next.js request context.
 *
 * Two invariants this module exists to enforce:
 *
 *  1. The callback reads exactly one parameter — `code`. There is no `next`,
 *     `returnTo`, or `redirect` parameter, so the endpoint cannot be used as an
 *     open redirect, and no invitation token can be smuggled through it.
 *  2. Every failure produces one fixed, generic message. Provider-controlled
 *     values (`error`, `error_code`, `error_description`, and the full query
 *     string) are never copied into the response or into any log.
 */

import type { CookieOptions } from "@supabase/ssr";

export const CALLBACK_FAILURE_MESSAGE = "La connexion n’a pas pu être terminée.";
export const CALLBACK_FAILURE_STATUS = 400;

/** The single parameter the callback is allowed to read. */
export const CALLBACK_CODE_PARAM = "code";

export interface CallbackCookieWrite {
  name: string;
  value: string;
  /** Serialized `Set-Cookie` attributes produced by the SSR cookie adapter. */
  options?: CookieOptions;
}

export interface CallbackExchange {
  ok: boolean;
  cookieWrites: CallbackCookieWrite[];
}

export type CallbackOutcome =
  /** Session established; send these cookies with the redirect to `/start`. */
  | { kind: "redirect"; destination: string; cookieWrites: CallbackCookieWrite[] }
  /** Nothing was exchanged; render the generic failure page. */
  | { kind: "failure"; message: string; cookieWrites: CallbackCookieWrite[] };

export interface DecideCallbackOutcomeInput {
  /** The raw `code` query value, or `null` when absent/blank. */
  code: string | null;
  /** Performs `exchangeCodeForSession(code)` and reports the cookie writes. */
  exchange: (code: string) => Promise<CallbackExchange>;
  /** Canonical post-authentication destination. */
  destination?: string;
}

/** Blank / whitespace-only codes are treated as missing. */
export function readCallbackCode(readParam: (name: string) => string | null): string | null {
  const raw = readParam(CALLBACK_CODE_PARAM);
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function decideCallbackOutcome({
  code,
  exchange,
  destination = "/start",
}: DecideCallbackOutcomeInput): Promise<CallbackOutcome> {
  if (code === null) {
    return { kind: "failure", message: CALLBACK_FAILURE_MESSAGE, cookieWrites: [] };
  }

  let outcome: CallbackExchange;
  try {
    outcome = await exchange(code);
  } catch {
    // A rejected exchange carries provider internals; they are discarded.
    return { kind: "failure", message: CALLBACK_FAILURE_MESSAGE, cookieWrites: [] };
  }

  if (!outcome.ok) {
    // Cookies written before the failure (e.g. a cleared session) still have to
    // reach the browser; the reason for failure is not disclosed.
    return {
      kind: "failure",
      message: CALLBACK_FAILURE_MESSAGE,
      cookieWrites: outcome.cookieWrites,
    };
  }

  return { kind: "redirect", destination, cookieWrites: outcome.cookieWrites };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Minimal, self-contained failure page.
 *
 * It contains the fixed message and two same-origin links. No query value, no
 * provider error text, and no authorization state is interpolated — the only
 * variable is a constant message.
 */
export function callbackFailureHtml(message: string = CALLBACK_FAILURE_MESSAGE): string {
  const safeMessage = escapeHtml(message);
  return `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8" />
    <meta name="robots" content="noindex" />
    <title>Gymtrack — connexion</title>
  </head>
  <body style="background:#020617;color:#e2e8f0;font-family:system-ui,sans-serif;margin:0;padding:3rem 1.5rem;">
    <main style="max-width:32rem;margin:0 auto;">
      <h1 style="font-size:1.5rem;margin:0 0 0.75rem;">Connexion non terminée</h1>
      <p style="line-height:1.6;color:#cbd5e1;">${safeMessage}</p>
      <p style="line-height:1.6;color:#cbd5e1;">
        <a style="color:#34d399;" href="/login">Retour à la connexion</a>
      </p>
    </main>
  </body>
</html>`;
}
