/**
 * View model for the two credential screens, `/login` and `/signup`.
 *
 * Field metadata lives here rather than in JSX so three things become testable
 * without a renderer:
 *
 *  - every field has an id, a matching label and an `autoComplete` token, which
 *    is what keeps the labels accessible and password managers working;
 *  - the error copy shown on screen is the same neutral, provider-safe string
 *    the submit layer already enforces, so no screen can grow a leak;
 *  - the pending label is a single place, so a submit in flight reads the same
 *    on both screens.
 *
 * Nothing here decides authentication, routing or messaging policy: those stay
 * in `@/lib/auth`, which is the security boundary. This module only describes
 * the surface that boundary is presented through.
 */

import { SIGNUP_CONFIRMATION_MESSAGE, SIGNUP_GENERIC_ERROR } from "../auth/auth-flow.ts";
import { linkAction, type ActionCopy, type PageCopy, type StatusTone } from "./presentation.ts";

export type AuthScreen = "login" | "signup";

export interface AuthFieldSpec {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly type: "email" | "password";
  readonly autoComplete: "email" | "current-password" | "new-password";
  readonly placeholder: string;
  readonly inputMode?: "email";
  readonly hint?: string;
  readonly minLength?: number;
  readonly required: true;
}

export const LOGIN_FIELDS: readonly AuthFieldSpec[] = [
  {
    id: "email",
    name: "email",
    label: "Email",
    type: "email",
    autoComplete: "email",
    inputMode: "email",
    placeholder: "you@example.com",
    required: true,
  },
  {
    id: "password",
    name: "password",
    label: "Password",
    type: "password",
    autoComplete: "current-password",
    placeholder: "Your password",
    required: true,
  },
];

export const SIGNUP_FIELDS: readonly AuthFieldSpec[] = [
  {
    id: "signup-email",
    name: "email",
    label: "Invited email address",
    type: "email",
    autoComplete: "email",
    inputMode: "email",
    placeholder: "you@example.com",
    hint: "Use the address your Gymtrack invitation was sent to.",
    required: true,
  },
  {
    id: "signup-password",
    name: "password",
    label: "Password",
    type: "password",
    autoComplete: "new-password",
    placeholder: "Choose a password",
    hint: "At least 8 characters.",
    minLength: 8,
    required: true,
  },
];

export function fieldsFor(screen: AuthScreen): readonly AuthFieldSpec[] {
  return screen === "login" ? LOGIN_FIELDS : SIGNUP_FIELDS;
}

export function pageCopyFor(screen: AuthScreen): PageCopy {
  return screen === "login"
    ? {
        eyebrow: "Gymtrack Space",
        title: "Sign in",
        lead: "Sign in with the email address and password for your Gymtrack account.",
        note: "Gymtrack accounts are created from an invitation, so the address you use must be one an organization invited.",
      }
    : {
        eyebrow: "Gymtrack Space",
        title: "Create account",
        lead: "Use the email address your Gymtrack invitation was sent to.",
        note: "Public gym signup is closed. This page only creates the account tied to your invitation; accept the invitation from the same browser. To bring a new gym to Gymtrack, request a demo instead.",
      };
}

/** One pending wording per screen, so a submit in flight never stutters. */
export function submitLabel(screen: AuthScreen, pending: boolean): string {
  if (!pending) return screen === "login" ? "Sign in" : "Create account";
  return screen === "login" ? "Signing in…" : "Creating account…";
}

/**
 * The neutral error copy. Deliberately not parameterised by anything the visitor
 * typed: a single fixed string cannot be turned into an account-existence or
 * provider-error oracle.
 */
export function errorMessageFor(screen: AuthScreen): string {
  return screen === "login" ? "Invalid email or password." : SIGNUP_GENERIC_ERROR;
}

/** The confirmation-required state, which replaces the form after a submit. */
export function confirmationState(message: string): {
  readonly tone: StatusTone;
  readonly label: string;
  readonly heading: string;
  readonly description: string;
  readonly steps: readonly string[];
} {
  return {
    tone: "positive",
    label: "Confirmation required",
    heading: "Check your email to continue",
    description: message || SIGNUP_CONFIRMATION_MESSAGE,
    steps: [
      "Open the confirmation email sent to the address you just used.",
      "Follow the link in that email to confirm your account.",
      "Gymtrack returns you to your invitation automatically afterwards.",
    ],
  };
}

/** The path to sign up from `/login`, and back to sign in from `/signup`. */
export function crossNavigation(screen: AuthScreen): {
  readonly prompt: string;
  readonly actions: readonly ActionCopy[];
} {
  return screen === "login"
    ? {
        prompt: "Invited to a gym and do not have an account yet?",
        actions: [
          linkAction("/signup", "Create account", "primary"),
          linkAction("/invite", "I have an invitation link"),
        ],
      }
    : {
        prompt: "Already have a Gymtrack account?",
        actions: [
          linkAction("/login", "Sign in", "primary"),
          linkAction("/book-demo", "Request a demo"),
        ],
      };
}

/** Where a signed-in visitor lands, mirrored only for the redirect notice. */
export function signedInNotice(): string {
  return "You are already signed in. Taking you to your workspace…";
}