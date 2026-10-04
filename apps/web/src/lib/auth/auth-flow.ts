/**
 * Pure decisions for the post-authentication entry flow.
 *
 * Two entry points converge here:
 *   - login  → `/start`
 *   - OAuth/email-confirmation callback → `/auth/callback` → `/start`
 *
 * `/start` is the single canonical decision route. It exists because the correct
 * destination depends on two facts that never live in the same place: the
 * server-side access context (roles, organizations) and the browser-only
 * pending invitation. Centralising the decision here keeps login, signup,
 * invite acceptance and the callback from growing four divergent copies.
 *
 * No `next` / `returnTo` mechanism exists. `/start` always routes on live state,
 * never on a URL-supplied destination, so there is no open-redirect surface to
 * harden and no allowlist to keep in sync. An invitation token must never appear
 * in callback navigation, and no navigation parameter exists that could carry
 * one.
 */

/** Where every successful authentication lands. */
export const AUTH_ENTRY_PATH = "/start";

export const CALLBACK_PATH = "/auth/callback";
export const SIGNUP_PATH = "/signup";
export const LOGIN_PATH = "/login";
export const INVITE_PATH = "/invite";
export const DASHBOARD_PATH = "/dashboard";
export const ADMIN_PATH = "/admin";
export const NO_ACCESS_PATH = "/no-access";

/**
 * Neutral, provider-safe copy. Never names a provider error, an error code, or
 * the submitted address, so it cannot be used to enumerate accounts.
 */
export const SIGNUP_GENERIC_ERROR = "We could not create your account. Please check your details and try again.";
export const SIGNUP_CONFIRMATION_MESSAGE = "If confirmation is required, check your email to continue.";

/**
 * The only URL `signUp` may hand back to the auth provider.
 *
 * Always the application callback. It never embeds an invitation token (that
 * would put a one-time secret in a query string, where it would be logged and
 * forwarded) and never embeds a return target.
 */
export function signupEmailRedirectTo(origin: string): string {
  let end = origin.length;
  while (end > 0 && origin[end - 1] === "/") end -= 1;
  return `${origin.slice(0, end)}${CALLBACK_PATH}`;
}

/**
 * Where to go once the user holds a session: finish the pending invitation
 * first, otherwise let `/start` decide.
 */
export function postAuthDestination(hasPendingInvitation: boolean): string {
  return hasPendingInvitation ? INVITE_PATH : AUTH_ENTRY_PATH;
}
