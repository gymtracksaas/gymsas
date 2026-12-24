/**
 * View model for every state `/invite` can show.
 *
 * `InviteScreenState` (in `@/lib/invitations/outcome`) decides *which* state the
 * visitor is in; this module decides how each one reads. Keeping the two apart
 * matters for two reasons:
 *
 *  - the security boundary stays untouched. The state machine still decides when
 *    the pending token is destroyed, and the only strings about an invitation are
 *    still the backend-derived ones passed in as `details`. Nothing here reads a
 *    token, so a token cannot become a title.
 *  - the states become visually and verbally distinct. In particular a transient
 *    "unavailable" is never dressed as "no longer valid": it keeps the saved
 *    invitation, invites a retry, and is never described as expired, revoked or
 *    used.
 */

import type { InviteScreenState } from "../invitations/outcome.ts";
import { linkAction, type ActionCopy, type ActionEmphasis, type StatusTone } from "./presentation.ts";

export type InviteAction =
  | { readonly kind: "link"; readonly href: string; readonly label: string; readonly emphasis: ActionEmphasis }
  /** In-place acceptance; the button owns its own pending label. */
  | { readonly kind: "accept"; readonly label: string; readonly pendingLabel: string }
  /** Reload in place, which re-runs fragment capture and resolve. */
  | { readonly kind: "retry"; readonly label: string };

export interface InvitationDetail {
  readonly label: string;
  readonly value: string;
}

export interface InviteView {
  readonly kind: InviteScreenState["state"];
  readonly status: string;
  readonly tone: StatusTone;
  readonly heading: string;
  readonly description: string;
  readonly steps?: readonly string[];
  readonly details?: readonly InvitationDetail[];
  readonly actions: readonly InviteAction[];
}

function links(...actions: readonly ActionCopy[]): readonly InviteAction[] {
  return actions.map((action) => ({ kind: "link", ...action }));
}

/**
 * The first colon separates a summary line into the label the screen shows and
 * the value it fills in. Splitting on the FIRST colon keeps an organization name
 * that itself contains a colon intact.
 *
 * A line labelled as a token is dropped unconditionally. The summary builder in
 * `@/lib/invitations/outcome` cannot produce one, so this is a belt-and-braces
 * guard on the last component before the screen: if that ever changed, a token
 * would disappear from the invite screen rather than appear in it.
 */
export function invitationDetails(lines: readonly string[]): InvitationDetail[] {
  const details: InvitationDetail[] = [];
  for (const line of lines) {
    const separator = line.indexOf(": ");
    if (separator <= 0) continue;
    const label = line.slice(0, separator);
    if (/token|jeton/i.test(label)) continue;
    details.push({ label, value: line.slice(separator + 2) });
  }
  return details;
}

/**
 * Human wording for the machine values the API returns, so "owner" and
 * "provisioning" read like the rest of the product. Anything the API reports
 * that is not a known vocabulary value is passed through untouched rather than
 * reinterpreted.
 */
function describeInvitationValue(label: string, value: string): string {
  if (label === "Rôle") {
    const lowered = value.toLowerCase();
    if (lowered === "owner") return "Propriétaire";
    if (lowered === "manager") return "Manager";
  }
  if (label === "État de la salle") {
    const lowered = value.toLowerCase();
    if (lowered === "provisioning") return "En préparation";
    if (lowered === "active") return "Active";
    if (lowered === "suspended") return "Suspendue";
  }
  return value;
}

function invitationDetailsWithLabels(lines: readonly string[]): InvitationDetail[] {
  return invitationDetails(lines).map((detail) => ({
    label: detail.label,
    value: describeInvitationValue(detail.label, detail.value),
  }));
}

/**
 * `summaryLines` are the backend-derived summary lines, passed through unchanged
 * for the resolved state and ignored everywhere else. The only value this module
 * is ever meant to be given is `invitationSummaryLines(invitation)`: no state
 * invents an invitation fact, and none of them can read a token, because the
 * token is not an input to any of them.
 */
export function inviteViewFor(
  state: InviteScreenState,
  summaryLines: readonly string[] = [],
): InviteView {
  switch (state.state) {
    case "loading":
      return {
        kind: "loading",
        status: "Vérification",
        tone: "neutral",
        heading: "Vérification de votre invitation",
        description:
          "Lecture de l’invitation enregistrée dans ce navigateur et vérification avec Gymtrack.",
        actions: [],
      };

    case "no-invitation":
      return {
        kind: "no-invitation",
        status: "Rien d’enregistré",
        tone: "neutral",
        heading: "Aucune invitation n’est enregistrée dans ce navigateur",
        description:
          "Gymtrack garde une invitation en attente dans le navigateur qui l’a ouverte : elle ne passe pas d’un appareil à l’autre. Ouvrez de nouveau le lien d’invitation sur cet appareil, ou connectez-vous avec le compte invité.",
        actions: links(linkAction("/login", "Se connecter", "primary"), linkAction("/", "Retour à l’accueil")),
      };

    case "sign-in-required":
      return {
        kind: "sign-in-required",
        status: "Invitation enregistrée",
        tone: "info",
        heading: "Connectez-vous pour accepter cette invitation",
        description:
          "Votre invitation est enregistrée dans ce navigateur. Connectez-vous avec l’adresse qui a reçu l’invitation, ou créez ce compte si vous ne l’avez pas encore : vous reviendrez directement ici.",
        actions: links(
          linkAction("/login", "Se connecter", "primary"),
          linkAction("/invite/account", "Créer un compte"),
        ),
      };

    case "confirmation-required":
      return {
        kind: "confirmation-required",
        status: "Confirmation nécessaire",
        tone: "caution",
        heading: "Confirmez d’abord votre adresse e-mail",
        description:
          "Gymtrack n’a pas encore pu accepter cette invitation, car le compte invité n’a pas confirmé son adresse e-mail. L’invitation reste valable et enregistrée dans ce navigateur.",
        steps: [
          "Ouvrez l’e-mail de confirmation Gymtrack envoyé à l’adresse invitée.",
          "Suivez le lien de confirmation de cet e-mail.",
          "Revenez sur cette page et acceptez l’invitation.",
        ],
        // No resend endpoint exists, so the honest actions are: re-check once
        // the visitor says they have confirmed, or go sign in.
        actions: [
          { kind: "retry", label: "J’ai confirmé : vérifier de nouveau" },
          ...links(linkAction("/login", "Se connecter"), linkAction("/", "Retour à l’accueil")),
        ],
      };

    case "invalid-invitation":
      return {
        kind: "invalid-invitation",
        status: "Non valide",
        tone: "critical",
        heading: "Cette invitation n’est plus valide",
        description:
          "Cette invitation ne peut pas être utilisée : elle a peut-être expiré, été remplacée, révoquée ou déjà utilisée. Rien n’a changé dans votre compte.",
        actions: links(
          linkAction("/login", "Se connecter"),
          linkAction("/", "Retour à l’accueil"),
        ),
      };

    case "storage-unavailable":
      return {
        kind: "storage-unavailable",
        status: "Stockage indisponible",
        tone: "caution",
        heading: "Le stockage du navigateur est indisponible",
        description:
          "Gymtrack n’a pas pu enregistrer cette invitation dans ce navigateur : elle n’a été ni vérifiée ni refusée. Autorisez le stockage pour Gymtrack dans ce navigateur, puis ouvrez de nouveau le lien d’invitation de votre e-mail sur cet appareil.",
        actions: links(linkAction("/", "Retour à l’accueil")),
      };

    case "unavailable":
      return {
        kind: "unavailable",
        status: "Problème de service",
        tone: "caution",
        heading: "Vérification de l’invitation indisponible",
        description:
          "Gymtrack ne répond pas : cette invitation n’a pas encore été vérifiée. Votre invitation est enregistrée et n’a pas été refusée. C’est un problème de service temporaire, pas une décision sur l’invitation.",
        actions: [{ kind: "retry", label: "Réessayer" }, ...links(linkAction("/login", "Se connecter"))],
      };

    case "failed":
      return {
        kind: "failed",
        status: "Non traitée",
        tone: "caution",
        heading: "Nous n’avons pas pu traiter cette invitation",
        description:
          "Gymtrack a renvoyé un résultat inattendu : rien n’a été modifié. Votre invitation est enregistrée et n’a pas été refusée.",
        actions: [{ kind: "retry", label: "Réessayer" }, ...links(linkAction("/login", "Se connecter"))],
      };

    case "ready": {
      const rows = invitationDetailsWithLabels(summaryLines);
      const organization = rows.find((row) => row.label === "Salle")?.value;
      const role = rows.find((row) => row.label === "Rôle")?.value;
      return {
        kind: "ready",
        status: "Invitation prête",
        tone: "positive",
        heading: "Vous avez reçu une invitation",
        description: organization
          ? `Acceptez pour rejoindre ${organization}${role ? ` avec le rôle ${role}` : ""}. Votre compte sera ajouté à cette salle.`
          : "Acceptez pour rejoindre la salle qui vous invite.",
        details: rows,
        actions: [{ kind: "accept", label: "Accepter l’invitation", pendingLabel: "Acceptation…" }],
      };
    }
  }
}