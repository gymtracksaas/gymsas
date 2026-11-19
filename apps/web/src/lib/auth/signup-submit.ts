/**
 * Account-creation step, isolated from React so it can be exercised against a
 * stubbed Supabase Auth client with no network and no real account.
 *
 * Security properties enforced here:
 * - the only Supabase entry point is `auth.signUp` on the publishable browser
 *   client. No service-role key, no admin API, no direct business-table write;
 * - `emailRedirectTo` is derived from the app origin and points at the
 *   application callback. It never embeds an invitation token or a return
 *   target, because both would land in a query string;
 * - failures collapse to one fixed generic message. Provider text is never
 *   returned, so the flow cannot be used to enumerate existing accounts.
 */

import {
  SIGNUP_CONFIRMATION_MESSAGE,
  SIGNUP_GENERIC_ERROR,
  postAuthDestination,
  signupEmailRedirectTo,
} from "./auth-flow.ts";

export interface SignupAuthClient {
  auth: {
    signUp(credentials: {
      email: string;
      password: string;
      options?: { emailRedirectTo?: string };
    }): Promise<{
      data: { session: unknown } | null;
      error: { message: string } | null;
    }>;
  };
}

export type SignupSubmitResult =
  /** Confirmation is disabled for this project and a session was returned. */
  | { kind: "session-established"; destination: string }
  /** The user must confirm their email address before continuing. */
  | { kind: "confirmation-required"; message: string }
  /** Anything else, including provider errors, collapsed to one message. */
  | { kind: "failed"; message: string };

export interface SignupSubmitInput {
  email: string;
  password: string;
  /** `window.location.origin`; used only to build the callback redirect. */
  origin: string;
  hasPendingInvitation: boolean;
  supabase: SignupAuthClient;
  verifyInvitation: (email: string) => Promise<"eligible" | "invalid" | "unavailable">;
}

export async function submitSignup({
  email,
  password,
  origin,
  hasPendingInvitation,
  supabase,
  verifyInvitation,
}: SignupSubmitInput): Promise<SignupSubmitResult> {
  if (!hasPendingInvitation) return { kind: "failed", message: SIGNUP_GENERIC_ERROR };
  try {
    if (await verifyInvitation(email) !== "eligible")
      return { kind: "failed", message: SIGNUP_GENERIC_ERROR };
  } catch {
    return { kind: "failed", message: SIGNUP_GENERIC_ERROR };
  }
  const destination = postAuthDestination(true);

  let outcome: Awaited<ReturnType<SignupAuthClient["auth"]["signUp"]>>;
  try {
    outcome = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: signupEmailRedirectTo(origin) },
    });
  } catch {
    // Intentionally generic: never surface provider details.
    return { kind: "failed", message: SIGNUP_GENERIC_ERROR };
  }

  if (outcome.error) {
    return { kind: "failed", message: SIGNUP_GENERIC_ERROR };
  }
  if (outcome.data?.session) {
    return { kind: "session-established", destination };
  }
  return { kind: "confirmation-required", message: SIGNUP_CONFIRMATION_MESSAGE };
}
