/**
 * Manual Owner-invitation link builder (GYM-32 — Admin Lite).
 *
 * Cross-worktree Wave 1 contract, fixed:
 *
 *     ${window.location.origin}/invite#token=<RAW_INVITATION_TOKEN>
 *
 * The token rides in the URL *fragment* because browsers never send a
 * fragment to a server. Never emit `?token=`, never derive the link from a
 * server-side URL, never log the link, never send it to analytics, and never
 * persist it anywhere. This module is deliberately dependency-free so it is
 * safe to import from a Client Component: it holds no secret, no env var and
 * no server-only code.
 */

/** Canonical invitation receiver route (owned by GYM-31). */
export const INVITATION_INVITE_PATH = "/invite";

/**
 * base64url alphabet only. A token matching this cannot terminate the
 * fragment and start a query string, a second fragment, or a new path.
 */
export const INVITATION_TOKEN_SHAPE = /^[A-Za-z0-9_-]+$/;

/**
 * GYM-27 issues `randomBytes(32).toString("base64url")` — exactly 43
 * base64url characters. Anything else is a contract drift, so the link is
 * withheld instead of handing an Admin a URL that cannot resolve.
 */
export const INVITATION_TOKEN_43_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export function isInvitationTokenShape(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    INVITATION_TOKEN_SHAPE.test(value)
  );
}

/**
 * Deterministic expiry label for the one-time hand-off UI.
 *
 * Deliberately locale- and timezone-independent: this component renders inside
 * the Admin's session (after a Server Action response), and a value that
 * differs between the server render and the client render would be a
 * hydration mismatch rather than a helpful local time. The Admin always sees
 * the unambiguous UTC form instead.
 */
export function formatInvitationExpiry(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return "an unknown date";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "an unknown date";
  return `${parsed.toISOString().replace("T", " ").slice(0, 16)} UTC`;
}

/**
 * Reduce a browser origin to its `scheme://host[:port]` form, or `null` when
 * the value is not a plain http(s) origin. Used so the manual link can only
 * ever be built from the browser's own origin.
 */
export function normalizeAdminOrigin(origin: unknown): string | null {
  if (typeof origin !== "string") return null;
  const trimmed = origin.trim();
  if (trimmed.length === 0) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username.length > 0 || parsed.password.length > 0) return null;
  if (parsed.search.length > 0 || parsed.hash.length > 0) return null;
  if (parsed.pathname !== "/" && parsed.pathname !== "") return null;

  return parsed.origin;
}

/**
 * Build the one-time manual invitation link, or return `null` when either the
 * origin or the token is unusable. The caller must treat `null` as "show a
 * safe generic error" and must never substitute a fallback URL.
 */
export function buildOwnerInvitationLink(
  origin: unknown,
  token: unknown,
): string | null {
  const normalizedOrigin = normalizeAdminOrigin(origin);
  if (normalizedOrigin === null) return null;
  if (typeof token !== "string") return null;
  if (!INVITATION_TOKEN_SHAPE.test(token)) return null;
  if (!INVITATION_TOKEN_43_SHAPE.test(token)) return null;
  return `${normalizedOrigin}${INVITATION_INVITE_PATH}#token=${token}`;
}
