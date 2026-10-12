/**
 * View model for the staff shell: the dashboard, the organization picker, and the
 * two recovery screens (`/no-access`, `/no-sites`).
 *
 * Everything here is derived from the canonical `getMeContext()` result the page
 * already resolved. No screen invents a fact: each role sees only the sites
 * returned for that context, and a signed-in account with no organizations
 * reports no workspace rather than a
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

export interface DashboardSite {
  readonly id: string;
  readonly name: string;
}

export type DashboardSitesView =
  /** Owner, nothing active yet: onboarding is still incomplete. */
  | {
      readonly kind: "empty";
      /** Certified owner copy, rendered as the prominent line. */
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
}

export function dashboardSitesView(
  organization: MeContextOrganization,
): DashboardSitesView {
  const sites = organization.sites;

  if (sites.length === 0) {
    if (organization.role === "owner") {
      return {
        kind: "empty",
        summary: "No sites are currently available in this workspace.",
        headline: "No sites are currently available in this workspace.",
        explanation: "Site details appear here when they are available for this organization.",
      };
    }
    if (organization.status !== "active") {
      return {
        kind: "empty",
        summary: "Site details are not available for this organization right now.",
        headline: "Site details are not available for this organization right now.",
        explanation: "Membership plans remain available from the workspace actions when the API permits access.",
      };
    }
    return {
      kind: "empty",
      summary: "No sites are assigned to you yet.",
      headline: "No sites are assigned to you yet.",
      explanation: "Site scoped work appears here when an owner assigns sites to you.",
    };
  }

  if (organization.role === "manager") {
    const summary = `${formatCount(sites.length, "site")} assigned to you`;
    return {
      kind: "list",
      summary,
      headline: summary,
      explanation:
        "You can act only in the sites listed here. If a site you expect is missing, ask an owner to assign it.",
      siteCaption: "Assigned to you",
      sites: sites.map((site) => ({ id: site.id, name: site.name })),
    };
  }

  const summary = formatCount(sites.length, "site");
  return {
    kind: "list",
    summary,
    headline: summary,
    explanation: "You can act in every site listed here.",
    siteCaption: "Site",
    sites: sites.map((site) => ({ id: site.id, name: site.name })),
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
    role: staffRoleStatus(organization.role),
    lifecycle: organizationLifecycle(organization.status),
    signedInEmail: input.signedInEmail,
    organizationCount: input.organizationCount,
    platformAdmin: input.platformAdmin,
    sites: dashboardSitesView(organization),
  };
}

export const DASHBOARD_EYEBROW = "Gymtrack · Staff workspace";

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
    const siteCount = organization.sites.length;
    return {
      id: organization.id,
      href: organizationHref(organization.id),
      name: organization.name,
      role: staffRoleStatus(organization.role),
      lifecycle: organizationLifecycle(organization.status),
      siteSummary: siteCount === 0 ? "No sites available" : formatCount(siteCount, "site"),
    };
  });
}

export function organizationPickerCopy(organizationCount: number): PageCopy {
  return {
    eyebrow: "Gymtrack Space",
    title: "Choose an organization",
    lead: `You are staff in ${formatCount(organizationCount, "organization")}. Pick the one to open; you can switch later from the workspace header.`,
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
    eyebrow: "Gymtrack Space",
    lead: "You are signed in to Gymtrack, and this account is not staff in any organization yet.",
    state: {
      status: "No workspace",
      tone: "neutral",
      title: "No Gymtrack workspace for this account",
      description:
        "This is an access fact, not a service problem: Gymtrack answered, and this account is not linked as staff to any organization. Nothing about your sign-in is broken.",
      steps: [
        "Ask an organization owner to send this email address a Gymtrack invitation.",
        "Open the invitation link from that email on this device.",
        "Sign in with the invited address, or create that account if you do not have it yet.",
      ],
      actions: [
        linkAction("/invite", "I have an invitation link", "primary"),
        linkAction("/", "Back to home"),
      ],
      logout: "secondary",
    },
  };
}

/**
 * An authenticated active Manager whose context has no site assignments.
 * The difference from `/no-access` is deliberate: they DO belong to
 * organizations, they just have no site scope to operate in yet.
 */
export function noSitesState(plansHref?: string): RecoveryScreen {
  return {
    eyebrow: "Gymtrack Space",
    lead: "You are a Manager, and this organization has no site assigned to you yet.",
    state: {
      status: "No site scope",
      tone: "caution",
      title: "You are not assigned to a site yet",
      description:
        "A Manager works inside assigned sites, so there is nothing site scoped to open yet. You still belong to this organization — this is about site scope, not about your account.",
      steps: [
        "Ask an owner to assign you to a site in this organization.",
        "Return to your workspace after the assignment is available.",
        "Open organization-wide work from your workspace actions while you wait.",
      ],
      actions: [
        linkAction("/select-organization", "Choose another organization", "primary"),
        ...(plansHref ? [linkAction(plansHref, "View membership plans")] : []),
        linkAction("/", "Back to home"),
      ],
      logout: "secondary",
    },
  };
}

export function shouldShowNoSitesRecovery(organization: MeContextOrganization): boolean {
  return organization.role === "manager" && organization.status === "active" && organization.sites.length === 0;
}
