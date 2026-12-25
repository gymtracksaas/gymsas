/**
 * Shared presentation vocabulary for the non-admin Gymtrack application
 * (GYM-32 product language).
 *
 * Pure data, no React and no class names: every screen — sign in, create
 * account, invitation, workspace chooser, dashboard, organization selection, no
 * access, no sites — builds its copy from these primitives. That is what makes
 * "one product" a checkable property instead of a visual coincidence.
 *
 * Three rules are encoded here rather than repeated per screen:
 *
 *  1. **Status is never colour alone.** Every status carries a visible `label`
 *     plus a `tone`; the tone only picks a palette, never the meaning.
 *  2. **A service problem and an access decision are different copy.** An outage
 *     is phrased as a temporary, retryable problem. It is never phrased as "no
 *     access", because an unreachable API says nothing about authorization.
 *  3. **Recovery is part of the message.** Every terminal state says what the
 *     visitor can do next, in the state's own actions.
 */

// Type-only imports: erased at runtime, so this module stays free of the server
// transport and can be loaded by the unit-test runner.
import type { OrganizationStatus, StaffRole } from "../api/me-context.ts";

/** Palette selector only. Always paired with a visible text label. */
export type StatusTone = "neutral" | "info" | "positive" | "caution" | "critical";

export type ActionEmphasis = "primary" | "secondary";

/** A navigation affordance. Buttons that act in place are not modelled here. */
export interface ActionCopy {
  readonly href: string;
  readonly label: string;
  readonly emphasis: ActionEmphasis;
}

/** A labelled status chip: text first, colour second. */
export interface StatusCopy {
  readonly tone: StatusTone;
  readonly label: string;
  readonly description: string;
}

/** Screen header: eyebrow, one `h1`, and a single lead paragraph. */
export interface PageCopy {
  readonly eyebrow: string;
  readonly title: string;
  readonly lead: string;
  /** Optional muted sentence under the lead, for a constraint worth stating. */
  readonly note?: string;
}

/**
 * A whole-screen state: what happened, why, and what to do next.
 *
 * `actions` are navigation. Sign-out is deliberately NOT one of them: it is a
 * POST form, never a link, so it is offered through its own `logout` slot.
 */
export interface StateCard {
  readonly status: string;
  readonly tone: StatusTone;
  readonly title: string;
  readonly description: string;
  readonly steps?: readonly string[];
  readonly actions: readonly ActionCopy[];
  /** Present means "also offer the POST /logout button", styled as given. */
  readonly logout?: ActionEmphasis;
}

/** Brand eyebrow shared by every unauthenticated and workspace-neutral screen. */
export const APP_EYEBROW = "Espace Gymtrack";

export function linkAction(
  href: string,
  label: string,
  emphasis: ActionEmphasis = "secondary",
): ActionCopy {
  return { href, label, emphasis };
}

/**
 * The role's visible label. `customRoleName` is the organization-defined role
 * name; without it a custom role reads as "Custom role" and never as "Manager".
 */
export function staffRoleLabel(role: StaffRole, customRoleName?: string): string {
  if (role === "owner") return "Propriétaire";
  if (role === "manager") return "Manager";
  return customRoleName ?? "Rôle personnalisé";
}

/**
 * What the role can actually do, stated from observed behaviour: an Owner acts
 * across the organization, every other role only in the sites assigned to it. No
 * permission is widened or implied beyond that.
 */
export function staffRoleScope(role: StaffRole): string {
  return role === "owner"
    ? "Toute la salle : vous pouvez agir sur tous les sites."
    : role === "manager"
      ? "Par site : vous pouvez agir seulement sur les sites qui vous sont attribués."
      : "Par site : vos actions suivent les droits que le propriétaire a donnés à ce rôle, sur les sites qui vous sont attribués.";
}

export function staffRoleStatus(role: StaffRole, customRoleName?: string): StatusCopy {
  return {
    tone: role === "owner" ? "info" : "neutral",
    label: staffRoleLabel(role, customRoleName),
    description: staffRoleScope(role),
  };
}

/**
 * Lifecycle wording shared by the dashboard and the organization picker, so an
 * organization's state reads the same wherever it appears.
 */
export function organizationLifecycle(status: OrganizationStatus): StatusCopy {
  switch (status) {
    case "active":
      return {
        tone: "positive",
        label: "Active",
        description: "Cette salle est active dans Gymtrack.",
      };
    case "provisioning":
      return {
        tone: "info",
        label: "En préparation",
        description:
          "La configuration est en cours. Une salle devient active dès qu’elle a un site et un seul propriétaire actif.",
      };
    case "suspended":
      return {
        tone: "critical",
        label: "Suspendue",
        description:
          "Gymtrack a suspendu cette salle. Si ce n’est pas prévu, contactez le propriétaire de la salle ou l’administration de la plateforme.",
      };
  }
}

/** `1 site` / `2 sites`, without a second pluralisation rule per screen. */
export function formatCount(count: number, singular: string, plural?: string): string {
  return `${count} ${count < 2 ? singular : (plural ?? `${singular}s`)}`;
}

/** The label every temporary-outage state carries, so they read alike. */
export const SERVICE_PROBLEM_STATUS = "Problème de service";

/**
 * Which screens a service problem can appear on. Each one keeps its own
 * certified headline (a page-level literal) and gets the same treatment here.
 */
export type ServiceProblemSubject = "dashboard" | "organizations" | "sites" | "access" | "workspaces" | "profile";

const SERVICE_PROBLEM_RETRY_HREF: Record<ServiceProblemSubject, string> = {
  dashboard: "/dashboard",
  organizations: "/select-organization",
  sites: "/start",
  access: "/start",
  workspaces: "/start",
  profile: "/profile",
};

/**
 * An infrastructure failure, rendered as retryable and explicitly not as an
 * access decision. `title` is supplied by the calling page so certified wording
 * stays owned by the page that shows it.
 */
export function serviceProblemState(
  subject: ServiceProblemSubject,
  title: string,
  description?: string,
): StateCard {
  return {
    status: SERVICE_PROBLEM_STATUS,
    tone: "caution",
    title,
    description:
      description ??
      "Le service Gymtrack ne répond pas. Votre accès n’a pas changé : réessayez dans un instant.",
    actions: [
      linkAction(SERVICE_PROBLEM_RETRY_HREF[subject], "Réessayer", "primary"),
      linkAction("/", "Retour à l’accueil"),
    ],
  };
}