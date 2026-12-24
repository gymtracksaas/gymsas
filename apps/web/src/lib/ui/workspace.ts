/**
 * The workspace chooser shown to an account that is both a Platform Admin and
 * staff.
 *
 * The decision to show it at all belongs to `decideStartRoute` in
 * `@/lib/auth/start-routing`, and this module changes nothing about it: given
 * the same routing projection it offers the same destinations. What lives here
 * is only the wording, because that is where the product can be vague — "Admin
 * workspace" tells a gym manager nothing.
 *
 * Both choices stay as narrow as they are elsewhere: "Platform administration"
 * points at `/admin`, which re-authorizes the capability from the canonical
 * context on every request, and "Staff workspace" points at `/dashboard`, which
 * serves only the organizations the API returned for this account. Neither entry
 * grants, widens or implies any permission.
 */

// Type-only: erased at runtime, so this module carries no routing code.
import type { StartRoutingContext } from "../auth/start-routing.ts";
import { formatCount } from "./presentation.ts";

export interface WorkspaceChoice {
  readonly id: "admin" | "staff";
  readonly href: string;
  readonly title: string;
  readonly description: string;
  readonly emphasis: "primary" | "secondary";
}

export const PLATFORM_ADMIN_CHOICE_TITLE = "Administration de la plateforme";
export const STAFF_CHOICE_TITLE = "Espace de la salle";

/**
 * Offered destinations for a routing projection. The chooser decision itself is
 * made upstream; this only describes what a workspace is, so the account can
 * pick one deliberately instead of landing somewhere by default.
 */
export function workspaceChoices(context: StartRoutingContext): WorkspaceChoice[] {
  if (context.status !== "ready") return [];

  const choices: WorkspaceChoice[] = [];
  if (context.platformAdmin) {
    choices.push({
      id: "admin",
      href: "/admin",
      title: PLATFORM_ADMIN_CHOICE_TITLE,
      description:
        "Créez et gérez les salles Gymtrack, leurs sites et les invitations des propriétaires dont dépend l’accès de l’équipe.",
      emphasis: context.organizationCount > 0 ? "primary" : "secondary",
    });
  }
  if (context.organizationCount > 0) {
    choices.push({
      id: "staff",
      href: "/dashboard",
      title: STAFF_CHOICE_TITLE,
      description: `Travaillez dans ${formatCount(context.organizationCount, "salle")} où vous êtes propriétaire ou Manager, et ouvrez les sites qui vous sont attribués.`,
      emphasis: context.platformAdmin ? "secondary" : "primary",
    });
  }
  return choices;
}

/** Explains why a chooser is being shown, and the difference between the two. */
export function chooserIntro(context: StartRoutingContext): string {
  if (context.status !== "ready" || !context.platformAdmin) {
    return "Gymtrack ouvre votre espace.";
  }
  return context.organizationCount > 0
    ? "Ce compte a accès à l’administration de la plateforme et à une salle. Ce sont deux espaces séparés : choisissez-en un maintenant, vous pourrez changer à tout moment."
    : "Ce compte a accès à l’administration de la plateforme. Il ne fait encore partie d’aucune équipe.";
}