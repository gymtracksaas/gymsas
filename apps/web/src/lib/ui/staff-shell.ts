/**
 * View model for the staff shell: the dashboard, the organization picker, and the
 * two recovery screens (`/no-access`, `/no-sites`).
 *
 * Everything here is derived from the canonical `getMeContext()` result the page
 * already resolved. No screen invents a fact: an owner with no sites reports
 * exactly that, a manager sees only the sites returned for their assignment, and a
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
  readonly workspace: StaffWorkspaceState;
}

/**
 * Certified owner copy. Kept verbatim: "no sites" for an Owner is an onboarding
 * state, not a permission problem, and the wording must not drift.
 */
export const NO_SITES_SUMMARY = "No sites in this organization yet.";

export function dashboardSitesView(
  organization: MeContextOrganization,
): DashboardSitesView {
  const { role, status, sites } = organization;

  if (status === "suspended" && role === "manager") {
    const summary = "Operational site choices are unavailable while this organization is suspended.";
    return {
      kind: "empty",
      summary,
      headline: summary,
      explanation: "This does not determine whether previous assignments or records are readable. The relevant domain API decides authorized reads.",
    };
  }

  if (status === "provisioning") {
    const summary = "Awaiting organization activation.";
    return {
      kind: "empty",
      summary,
      headline: summary,
      explanation: "Operational site choices and changes are unavailable until the organization is activated.",
    };
  }

  if (sites.length === 0) {
    if (role === "owner") {
      return {
        kind: "empty",
        summary: NO_SITES_SUMMARY,
        headline: NO_SITES_SUMMARY,
        explanation: "You can use the organization workspace and manage organization-level Plans. Site-scoped changes require a site.",
      };
    }
    return {
      kind: "empty",
      summary: "No sites are assigned to you yet.",
      headline: "No sites are assigned to you yet.",
      explanation:
        "You can use the organization workspace and organization-wide read features. Site-scoped changes require an actual assignment.",
    };
  }

  const readOnly = status === "suspended";
  if (role === "manager") {
    const summary = `${formatCount(sites.length, "site")} assigned to you`;
    return {
      kind: "list",
      summary,
      headline: summary,
      explanation: readOnly
        ? "This organization is suspended: changes are unavailable. The returned sites are read context only; domain APIs determine accessible records."
        : "You can work only within the assigned sites returned for this organization.",
      siteCaption: readOnly ? "Read-only site context" : "Assigned to you",
      sites: sites.map((site) => ({ id: site.id, name: site.name, timezone: site.timezone })),
    };
  }

  const summary = `${formatCount(sites.length, "site")} in this organization`;
  return {
    kind: "list",
    summary,
    headline: summary,
    explanation: readOnly
      ? "This organization is suspended: changes are unavailable. The returned sites are read context only; domain APIs determine accessible records."
      : "These are the sites returned for your organization.",
    siteCaption: readOnly ? "Read-only site context" : "Organization site",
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
    role: staffRoleStatus(organization.role),
    lifecycle: organizationLifecycle(organization.status),
    signedInEmail: input.signedInEmail,
    organizationCount: input.organizationCount,
    platformAdmin: input.platformAdmin,
    sites: dashboardSitesView(organization),
    workspace: staffWorkspaceStateFor(organization),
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
    const siteSummary = organization.status === "provisioning"
      ? "Awaiting activation"
      : organization.status === "suspended" && organization.role === "manager"
        ? "Read-only — operational sites unavailable"
        : organization.status === "suspended"
          ? `${formatCount(organization.sites.length, "site")} in read context`
          : organization.sites.length === 0
            ? organization.role === "owner" ? "No sites set up" : "No assigned site scope"
            : organization.role === "manager"
              ? `${formatCount(organization.sites.length, "assigned site")}`
              : `${formatCount(organization.sites.length, "site")} returned`;
    return {
      id: organization.id,
      href: organizationHref(organization.id),
      name: organization.name,
      role: staffRoleStatus(organization.role),
      lifecycle: organizationLifecycle(organization.status),
      siteSummary,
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
 * An authenticated manager whose memberships have no active site assignments.
 * The difference from `/no-access` is deliberate: they DO belong to
 * organizations, they just have no site scope to operate in yet.
 */
export function noSitesState(): RecoveryScreen {
  return {
    eyebrow: "Gymtrack Space",
    lead: "You are a Manager, and this organization has no active site assigned to you.",
    state: {
      status: "No site scope",
      tone: "caution",
      title: "You are not assigned to an active site yet",
      description:
        "A Manager works inside the sites assigned to them, so there is nothing to open until an owner activates a site and assigns it. You still belong to your organizations — this is about site scope, not about your account.",
      steps: [
        "Ask an owner to activate a site in this organization.",
        "Ask that owner to assign you to a site in this organization.",
        "Return to this organization workspace; the site appears as soon as the assignment is active.",
      ],
      actions: [
        linkAction("/select-organization", "Choose another organization", "primary"),
        linkAction("/", "Back to home"),
      ],
      logout: "secondary",
    },
  };
}
