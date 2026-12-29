/**
 * Pure proxy route policy.
 *
 * Split out of `proxy.ts` so the decisions can be unit-tested without a Next.js
 * request context, and so the route lists have exactly one definition.
 *
 * Route classification:
 *   - PROTECTED prefixes require a session. `/start` is the canonical
 *     post-authentication decision route and is therefore protected, as are the
 *     pages it can route to.
 *   - The auth-flow routes stay PUBLIC: `/login`, `/signup`, `/auth/callback`
 *     and `/invite`. `/invite` MUST stay reachable while unauthenticated,
 *     because the raw invitation token lives in the URL fragment and the
 *     browser — not the server — has to capture it.
 *
 * Redirect rules are deliberately minimal, to avoid loops:
 *   - authenticated `/login` → `/start` (never `/dashboard`, which would skip
 *     pending-invitation detection);
 *   - unauthenticated protected path → `/login`.
 *
 * `/invite` is intentionally NOT redirected when authenticated: the invitee may
 * hold an invitation for an organization they are not yet staff of, and
 * `/start` would send them elsewhere before the invitation is accepted.
 *
 * The matcher values must stay literal constants so Next.js can statically
 * analyze them.
 */

export const PROTECTED_PREFIXES = [
  "/start",
  "/dashboard",
  "/admin",
  "/select-organization",
  "/no-access",
  "/no-sites",
  "/onboarding/first-site",
] as const;

/** Public routes required by the authentication flow. */
export const PUBLIC_AUTH_ROUTES = [
  "/login",
  "/signup",
  "/auth/callback",
  "/invite",
  "/forgot-password",
  "/reset-password",
] as const;

export const PROXY_PASSTHROUGH_ROUTES = [
  "/dashboard/deadlines/checkout-read",
  "/dashboard/deadlines/last-reminder",
  "/dashboard/deadlines/message-check",
  "/dashboard/deadlines/message-texts",
  "/dashboard/deadlines/reminder-queue",
  "/dashboard/deadlines/reminder-state",
  "/dashboard/member-search",
  "/dashboard/members/payments-read",
  "/dashboard/memberships/member-search",
  "/dashboard/payments/collector-search",
  "/dashboard/deadlines/export",
  "/dashboard/gym/export",
] as const;

function isProxyPassthroughRoute(pathname: string): boolean {
  return (PROXY_PASSTHROUGH_ROUTES as readonly string[]).includes(pathname);
}

export function isTransientProxyAuthError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; status?: unknown; code?: unknown; message?: unknown };
  if (candidate.name === "AuthSessionMissingError") return false;
  if (typeof candidate.status === "number") {
    if (candidate.status === 0 || candidate.status === 429 || candidate.status >= 500) return true;
    if (candidate.status >= 400 && candidate.status < 500) return false;
  }
  if (candidate.name === "AuthRetryableFetchError" || candidate.name === "AbortError" || candidate.name === "TimeoutError") {
    return true;
  }
  if (candidate.code === "ETIMEDOUT" || candidate.code === "ECONNRESET" || candidate.code === "ECONNREFUSED") {
    return true;
  }
  if (typeof candidate.message === "string") {
    return /(fetch failed|network|timeout|timed out|aborted|jwks|econnrefused|econnreset|enotfound|etimedout)/i.test(candidate.message);
  }
  return false;
}

export const PROXY_MATCHER = [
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
  // Kept in the matcher so the Supabase session is refreshed for the
  // invite page and its POST relays too, even though nothing is redirected.
  "/invite/:path*",
] as const;

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export type ProxyDecision =
  | { kind: "pass" }
  | { kind: "redirect"; pathname: string };

export function decideProxyRoute(input: {
  pathname: string;
  authenticated: boolean;
  reauthenticate?: boolean;
  authUnavailable?: boolean;
}): ProxyDecision {
  const { pathname, authenticated } = input;

  if (isProxyPassthroughRoute(pathname)) {
    return { kind: "pass" };
  }

  if (input.authUnavailable) {
    return { kind: "pass" };
  }

  // Only redirect away from /login when authenticated, so an anonymous visitor
  // can always sign in and the hop cannot bounce.
  if (authenticated && pathname === "/login" && !input.reauthenticate) {
    return { kind: "redirect", pathname: "/start" };
  }

  // Only redirect into /login when unauthenticated, so a signed-in user is
  // never bounced back into the auth flow.
  if (!authenticated && isProtectedPath(pathname)) {
    return { kind: "redirect", pathname: "/login" };
  }

  return { kind: "pass" };
}

export interface ProxyRedirectPlan {
  url: URL;
  cookies: { name: string; value: string }[];
  headers: Record<string, string>;
}

const SESSION_SCOPED_HEADERS = ["cache-control", "expires", "pragma"] as const;

/**
 * Describe a redirect that must carry the refreshed Supabase session with it.
 *
 * A plain `NextResponse.redirect()` drops the cookies (and session headers)
 * written into the session response during refresh, so rotated auth cookies are
 * lost on every `/login` → `/start` and protected → `/login` hop.
 *
 * The plan is computed here, as pure data, so the cookie-preservation rule can
 * be asserted in a unit test; `proxy-response.ts` is only the thin adapter that
 * applies it. Any caller-supplied query string is dropped: a proxy redirect must
 * never forward an attacker-chosen destination parameter.
 */
export function planProxyRedirect(input: {
  requestUrl: URL;
  pathname: string;
  sessionCookies: { name: string; value: string }[];
  sessionHeaders: (name: string) => string | null;
}): ProxyRedirectPlan {
  const url = new URL(input.requestUrl.href);
  url.pathname = input.pathname;
  url.search = "";
  url.hash = "";

  const headers: Record<string, string> = {};
  for (const name of SESSION_SCOPED_HEADERS) {
    const value = input.sessionHeaders(name);
    if (value !== null) headers[name] = value;
  }

  return {
    url,
    cookies: input.sessionCookies.map(({ name, value }) => ({ name, value })),
    headers,
  };
}
