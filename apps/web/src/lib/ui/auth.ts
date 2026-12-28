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
import { TRIAL_REQUEST_LABEL, TRIAL_REQUEST_PATH } from "./demo-request.ts";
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
    label: "E-mail",
    type: "email",
    autoComplete: "email",
    inputMode: "email",
    placeholder: "vous@exemple.com",
    required: true,
  },
  {
    id: "password",
    name: "password",
    label: "Mot de passe",
    type: "password",
    autoComplete: "current-password",
    placeholder: "Votre mot de passe",
    required: true,
  },
];

export const SIGNUP_FIELDS: readonly AuthFieldSpec[] = [
  {
    id: "signup-email",
    name: "email",
    label: "Adresse e-mail invitée",
    type: "email",
    autoComplete: "email",
    inputMode: "email",
    placeholder: "vous@exemple.com",
    hint: "Utilisez l’adresse qui a reçu votre invitation Gymtrack.",
    required: true,
  },
  {
    id: "signup-password",
    name: "password",
    label: "Mot de passe",
    type: "password",
    autoComplete: "new-password",
    placeholder: "Choisissez un mot de passe",
    hint: "Au moins 8 caractères.",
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
        eyebrow: "Espace Gymtrack",
        title: "Se connecter",
        lead: "Connectez-vous avec l’adresse e-mail et le mot de passe de votre compte Gymtrack.",
        note: "Les comptes Gymtrack sont créés à partir d’une invitation : utilisez l’adresse invitée par une salle.",
      }
    : {
        eyebrow: "Espace Gymtrack",
        title: "Créer un compte",
        lead: "Utilisez l’adresse e-mail qui a reçu votre invitation Gymtrack.",
        note: "L’inscription publique d’une salle est fermée. Cette page crée seulement le compte lié à votre invitation ; acceptez l’invitation depuis le même navigateur. Pour ajouter une nouvelle salle à Gymtrack, demandez un essai gratuit.",
      };
}

/** One pending wording per screen, so a submit in flight never stutters. */
export function submitLabel(screen: AuthScreen, pending: boolean): string {
  if (!pending) return screen === "login" ? "Se connecter" : "Créer un compte";
  return screen === "login" ? "Connexion…" : "Création du compte…";
}

/**
 * The neutral error copy. Deliberately not parameterised by anything the visitor
 * typed: a single fixed string cannot be turned into an account-existence or
 * provider-error oracle.
 */
export function errorMessageFor(screen: AuthScreen): string {
  return screen === "login" ? "Adresse e-mail ou mot de passe incorrect." : SIGNUP_GENERIC_ERROR;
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
    label: "Confirmation nécessaire",
    heading: "Consultez votre e-mail pour continuer",
    description: message || SIGNUP_CONFIRMATION_MESSAGE,
    steps: [
      "Ouvrez l’e-mail de confirmation envoyé à l’adresse que vous venez d’utiliser.",
      "Suivez le lien de cet e-mail pour confirmer votre compte.",
      "Gymtrack vous ramène ensuite automatiquement à votre invitation.",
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
        prompt: "Vous ouvrez une salle ou vous êtes déjà invité ?",
        actions: [
          linkAction(TRIAL_REQUEST_PATH, TRIAL_REQUEST_LABEL, "primary"),
          linkAction("/invite", "J’ai un lien d’invitation"),
        ],
      }
    : {
        prompt: "Vous avez déjà un compte Gymtrack ?",
        actions: [
          linkAction("/login", "Se connecter", "primary"),
          linkAction(TRIAL_REQUEST_PATH, TRIAL_REQUEST_LABEL),
        ],
      };
}

/** Where a signed-in visitor lands, mirrored only for the redirect notice. */
export function signedInNotice(): string {
  return "Vous êtes déjà connecté. Ouverture de votre espace…";
}