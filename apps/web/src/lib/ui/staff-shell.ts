/**
 * View model for the staff shell: the dashboard, the organization picker, and the
 * two recovery screens (`/no-access`, `/no-sites`).
 *
 * Everything here is derived from the canonical `getMeContext()` result the page
 * already resolved. No screen invents a fact: an owner with no sites reports
 * exactly that, a manager sees only the operational sites returned by the API, and a
 * signed-in account with no organizations reports no workspace rather than a
 * service problem.
 *
 * The distinction that matters most is between an *access fact* and a *service
 * problem*. Both can leave a signed-in visitor with nothing to do, so they must
 * not look alike: `/no-access` is neutral-toned and says so explicitly, while
 * outage states are caution-toned, retryable, and say that access has not
 * changed. A visitor must never read one as the other.
 */

// Type-only: erased at runtime, so no server transport is pulled in.
import type { MeContextOrganization } from "../api/me-context.ts";
import {
  formatCount,
  linkAction,
  organizationLifecycle,
  staffRoleStatus,
  type PageCopy,
  type StateCard,
  type StatusCopy,
} from "./presentation.ts";
import { staffWorkspaceStateFor, type StaffWorkspaceState } from "./staff-workspace-state.ts";

export interface DashboardSite {
  readonly id: string;
  readonly name: string;
  readonly timezone: string;
}

export type DashboardSitesView =
  /** No operational choices; copy depends on role and lifecycle. */
  | {
      readonly kind: "empty";
      /** Human-readable state summary. */
      readonly summary: string;
      /** One sentence for the whole section, summary included. */
      readonly headline: string;
      readonly explanation: string;
    }
  | {
      readonly kind: "list";
      readonly summary: string;
      readonly headline: string;
      readonly explanation: string;
      readonly siteCaption: string;
      readonly sites: readonly DashboardSite[];
    };

export interface DashboardView {
  readonly organizationName: string;
  readonly role: StatusCopy;
  readonly lifecycle: StatusCopy;
  readonly signedInEmail: string | null;
  readonly organizationCount: number;
  readonly platformAdmin: boolean;
  readonly sites: DashboardSitesView;
  readonly workspace: StaffWorkspaceState;
}

/** Actual site collection is operational/read context, not a site activation fact. */
export const NO_SITES_SUMMARY = "Aucun site dans cette salle pour le moment.";

export function dashboardSitesView(
  organization: MeContextOrganization,
): DashboardSitesView {
  const { role, status, sites } = organization;

  // A suspended non-Owner has no operational site choices by API contract; this
  // does NOT prove there are no assigned sites or authorized historical reads.
  if (status === "suspended" && role !== "owner") {
    const summary = "Le choix des sites est indisponible tant que cette salle est suspendue.";
    return {
      kind: "empty",
      summary,
      headline: summary,
      explanation: "Vos anciennes fiches peuvent rester visibles selon votre accès.",
    };
  }

  if (status === "provisioning") {
    const summary = "En attente de l’activation de la salle.";
    return {
      kind: "empty",
      summary,
      headline: summary,
      explanation: "Le choix des sites et les modifications sont indisponibles jusqu’à l’activation de la salle.",
    };
  }

  if (sites.length === 0) {
    const summary = role === "owner"
      ? NO_SITES_SUMMARY
      : "Aucun site ne vous est attribué pour le moment.";
    return {
      kind: "empty",
      summary,
      headline: summary,
      explanation: role === "owner"
        ? "Vous pouvez continuer à utiliser l’espace de la salle pendant la configuration des sites."
        : "Vous pouvez toujours ouvrir l’espace de la salle. Demandez au propriétaire de vous attribuer un site pour utiliser les fonctions liées aux sites.",
    };
  }

  const readOnly = status === "suspended";
  const siteScoped = role !== "owner";
  const summary = siteScoped
    ? `${formatCount(sites.length, "site")} ${sites.length === 1 ? "attribué" : "attribués"}`
    : `${formatCount(sites.length, "site")} dans cette salle`;
  return {
    kind: "list",
    summary,
    headline: summary,
    explanation: readOnly
      ? "Cette salle est suspendue : les sites restent visibles, mais les modifications sont indisponibles."
      : siteScoped
        ? "Vous pouvez travailler seulement sur les sites qui vous sont attribués dans cette salle."
        : "Voici les sites de votre salle.",
    siteCaption: readOnly ? "Site en lecture seule" : siteScoped ? "Site attribué" : "Site de la salle",
    sites: sites.map((site) => ({ id: site.id, name: site.name, timezone: site.timezone })),
  };
}

export function dashboardViewFor(input: {
  readonly organization: MeContextOrganization;
  readonly signedInEmail: string | null;
  readonly organizationCount: number;
  readonly platformAdmin: boolean;
}): DashboardView {
  const { organization } = input;
  return {
    organizationName: organization.name,
    role: staffRoleStatus(organization.role, organization.customRole?.name),
    lifecycle: organizationLifecycle(organization.status),
    signedInEmail: input.signedInEmail,
    organizationCount: input.organizationCount,
    platformAdmin: input.platformAdmin,
    sites: dashboardSitesView(organization),
    workspace: staffWorkspaceStateFor(organization),
  };
}

export const DASHBOARD_EYEBROW = "Gymtrack · Espace de travail";

/* Organization picker ------------------------------------------------------ */

export interface OrganizationOption {
  readonly id: string;
  readonly href: string;
  readonly name: string;
  readonly role: StatusCopy;
  readonly lifecycle: StatusCopy;
  readonly siteSummary: string;
}

export function organizationHref(organizationId: string): string {
  return `/dashboard?organization=${encodeURIComponent(organizationId)}`;
}

/**
 * One row per organization the API returned. The id in the query string is
 * only a request for which one to open: the dashboard re-validates it against
 * the same context on every request.
 */
export function organizationOptions(
  organizations: readonly MeContextOrganization[],
): OrganizationOption[] {
  return organizations.map((organization) => {
    const siteSummary = organization.status === "provisioning"
      ? "En attente d’activation"
      : organization.status === "suspended" && organization.role !== "owner"
        ? "Lecture seule : sites indisponibles"
        : organization.status === "suspended"
          ? `${formatCount(organization.sites.length, "site")} en lecture seule`
          : organization.sites.length === 0
            ? organization.role === "owner" ? "Aucun site configuré" : "Aucun site attribué"
            : organization.role !== "owner"
              ? formatCount(organization.sites.length, "site attribué", "sites attribués")
              : formatCount(organization.sites.length, "site");
    return {
      id: organization.id,
      href: organizationHref(organization.id),
      name: organization.name,
      role: staffRoleStatus(organization.role, organization.customRole?.name),
      lifecycle: organizationLifecycle(organization.status),
      siteSummary,
    };
  });
}

export function organizationPickerCopy(organizationCount: number): PageCopy {
  return {
    eyebrow: "Espace Gymtrack",
    title: "Choisissez une organisation",
    lead: `Vous faites partie de ${formatCount(organizationCount, "organisation")}. Choisissez celle à ouvrir ; vous pourrez changer plus tard depuis l’en-tête.`,
  };
}

/* Recovery states ---------------------------------------------------------- */

export interface RecoveryScreen {
  readonly eyebrow: string;
  readonly lead: string;
  readonly state: StateCard;
}

/**
 * A signed-in account with no staff membership. Neutral-toned on purpose: this
 * is a fact about the account, and it must not read like an outage.
 */
export function noAccessState(): RecoveryScreen {
  return {
    eyebrow: "Espace Gymtrack",
    lead: "Vous êtes connecté à Gymtrack, mais ce compte ne fait encore partie d’aucune équipe.",
    state: {
      status: "Aucun espace",
      tone: "neutral",
      title: "Aucun espace Gymtrack pour ce compte",
      description:
        "Ce n’est pas un problème de service : Gymtrack a répondu, et ce compte ne fait partie de l’équipe d’aucune salle. Votre connexion fonctionne normalement.",
      steps: [
        "Demandez au propriétaire d’une salle d’envoyer une invitation Gymtrack à cette adresse e-mail.",
        "Ouvrez le lien d’invitation de cet e-mail sur cet appareil.",
        "Connectez-vous avec l’adresse invitée, ou créez ce compte si vous ne l’avez pas encore.",
      ],
      actions: [
        linkAction("/invite", "J’ai un lien d’invitation", "primary"),
        linkAction("/", "Retour à l’accueil"),
      ],
      logout: "secondary",
    },
  };
}

/**
 * A genuinely unassigned active Manager's site-scope recovery state.
 * The difference from `/no-access` is deliberate: they DO belong to
 * organizations, they just have no site scope to operate in yet.
 */
export function noSitesState(): RecoveryScreen {
  return {
    eyebrow: "Espace Gymtrack",
    lead: "Vous êtes Manager, mais aucun site ne vous est attribué dans la salle choisie.",
    state: {
      status: "Aucun site",
      tone: "caution",
      title: "Aucun site ne vous est encore attribué",
      description:
        "Il faut un site attribué pour travailler sur un site, mais les fonctions en lecture seule de toute la salle peuvent rester disponibles. Cela concerne vos sites, pas votre compte.",
      steps: [
        "Ouvrez l’espace de la salle choisie pour les fonctions valables pour toute la salle.",
        "Demandez à un propriétaire de vous attribuer un site.",
        "Revenez dans l’espace après la mise à jour.",
      ],
      actions: [
        linkAction("/select-organization", "Choisir une autre organisation", "primary"),
        linkAction("/", "Retour à l’accueil"),
      ],
      logout: "secondary",
    },
  };
}