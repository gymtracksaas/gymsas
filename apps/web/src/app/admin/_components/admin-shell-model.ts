/**
 * Admin Lite shell model (GYM-32).
 *
 * Pure data and pure functions: no React, no Next.js, no request context, no
 * transport. Every decision the Admin shell makes — which destination is
 * current, and what an already-decided authorization outcome renders as — is
 * made here so it can be unit-tested directly. The `.tsx` files beside this one
 * only draw what this file decides.
 *
 * Two invariants this file exists to hold:
 *
 *   1. Authorization is NOT decided here. `adminShellState()` maps an already
 *      decided `AdminAccessDecision` onto a render-or-redirect state and does
 *      nothing else. The capability itself comes from the canonical
 *      `getMeContext()` through `decideAdminAccess()` in
 *      `app/admin/layout.tsx`, which is the only Platform Admin authorization
 *      boundary.
 *   2. A service failure is never an access denial. `unavailable` carries no
 *      `href`: it renders the retry state. Only a confirmed non-Admin is sent to
 *      `/no-access`, so an outage can never be reported as "you do not have
 *      access".
 */

import type { AdminAccessDecision } from "../../../lib/api/admin-access.ts";

/**
 * Where `/admin` lands. This is a distinct child route *inside* the Admin
 * segment, not a path outside it. The index redirect therefore targets a
 * different route than the index itself, so it cannot redirect to itself and
 * the layout cannot be re-entered in a loop.
 */
export const ADMIN_LANDING_PATH = "/admin/organizations";

/** The gym-side workspace picker: the way back out of Platform Admin. */
export const SWITCH_WORKSPACE_PATH = "/start";

/** The existing logout flow. Always POSTed, never a plain GET link. */
export const LOGOUT_PATH = "/logout";

export type AdminDestinationId =
  | "organizations"
  | "create_organization"
  | "applications"
  | "plans"
  | "switch_workspace"
  | "log_out";

/**
 * How a destination claims the current page:
 *
 *   `exact`  — current only on this exact path.
 *   `prefix` — current on this path and every child of it.
 *   `none`   — leaves the Admin workspace entirely, so it is never current here.
 */
export type AdminDestinationMatch = "exact" | "prefix" | "none";

export interface AdminDestination {
  readonly id: AdminDestinationId;
  readonly label: string;
  readonly href: string;
  /** Accessible/visual clarification of where the destination leads. */
  readonly description: string;
  readonly match: AdminDestinationMatch;
  /** Present only where the destination is not a plain GET navigation link. */
  readonly method?: "get" | "post";
}

/**
 * The Admin workspace sections. Both destinations exist in this segment; no
 * module that does not exist is ever offered.
 *
 * `Organizations` matches as a prefix so it stays current on an organization's
 * detail page, while `Create organization` matches exactly. The most specific
 * match wins, so the list section never claims the create page.
 */
export const ADMIN_SECTION_DESTINATIONS = [
  {
    id: "organizations",
    label: "Organizations",
    href: "/admin/organizations",
    description: "Every Gymtrack organization and its onboarding progress.",
    match: "prefix",
    method: "get",
  },
  {
    id: "create_organization",
    label: "Create organization",
    href: "/admin/organizations/new",
    description: "Add a new organization and start onboarding a gym.",
    match: "exact",
    method: "get",
  },
  {
    id: "applications",
    label: "Applications",
    href: "/admin/applications",
    description: "Book a Demo requests waiting for a Platform Admin decision.",
    match: "prefix",
    method: "get",
  },
  {
    id: "plans",
    label: "GymTrack plans",
    href: "/admin/plans",
    description: "What gyms pay Gymtrack for: price, duration and member limit.",
    match: "prefix",
    method: "get",
  },
] as const satisfies readonly AdminDestination[];

/**
 * Account-level actions that leave or end the Admin session. They sit beside
 * the sections rather than among them, because they are not Admin sections.
 */
export const ADMIN_ACCOUNT_DESTINATIONS = [
  {
    id: "switch_workspace",
    label: "Switch workspace",
    href: SWITCH_WORKSPACE_PATH,
    description: "Leave Platform Admin and open one of your own gym workspaces.",
    match: "none",
    method: "get",
  },
  {
    id: "log_out",
    label: "Log out",
    href: LOGOUT_PATH,
    description: "End this session and return to the sign-in page.",
    match: "none",
    method: "post",
  },
] as const satisfies readonly AdminDestination[];

export const ADMIN_DESTINATIONS: readonly AdminDestination[] = [
  ...ADMIN_SECTION_DESTINATIONS,
  ...ADMIN_ACCOUNT_DESTINATIONS,
];

/** An Admin section destination, narrowed for the navigation renderer. */
export type AdminSectionDestination = (typeof ADMIN_SECTION_DESTINATIONS)[number];

/** The current section, as the renderer needs it. */
export interface ActiveAdminDestination {
  readonly id: AdminDestinationId;
  readonly label: string;
  readonly href: string;
  /** The only `aria-current` token an active navigation link carries. */
  readonly ariaCurrent: "page";
}

/**
 * Reduce a browser pathname to the path this shell matches on.
 *
 * Query strings and fragments are dropped (neither is a route), and a trailing
 * slash is normalized so `/admin/organizations/` and `/admin/organizations` are
 * one destination rather than two.
 */
export function normalizeAdminPathname(pathname: string): string {
  const withoutFragment = pathname.split("#")[0];
  const path = withoutFragment.split("?")[0];
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function matchesDestination(path: string, destination: AdminDestination): boolean {
  if (destination.match === "none") return false;
  if (destination.match === "exact") return path === destination.href;
  return path === destination.href || path.startsWith(`${destination.href}/`);
}

/**
 * Every Admin section that claims this pathname, least specific first.
 *
 * A nested section can be claimed by its ancestor as well — `/admin/organizations`
 * matches `/admin/organizations/new` — so the current destination is chosen from
 * this list rather than from a boolean test per item. That keeps the active state
 * a single, deterministic value instead of one per matching link. The order is
 * computed, not assumed from how the destinations happen to be declared.
 */
export function matchingAdminSections(
  pathname: string,
): readonly AdminSectionDestination[] {
  const path = normalizeAdminPathname(pathname);
  return ADMIN_SECTION_DESTINATIONS.filter((destination) =>
    matchesDestination(path, destination),
  ).sort((a, b) => a.href.length - b.href.length);
}

/**
 * Which Admin section, if any, owns this pathname.
 *
 * The most specific match wins (longest href), so a nested destination such as
 * `/admin/organizations/new` is reported as current instead of being masked by
 * its `/admin/organizations` ancestor. Returns `null` outside the Admin
 * sections — including on `/admin` itself, which is a redirect rather than a
 * section, and on any page the account actions lead to.
 */
export function resolveActiveAdminDestination(
  pathname: string,
): ActiveAdminDestination | null {
  const matches = matchingAdminSections(pathname);
  const winner = matches[matches.length - 1];
  if (winner === undefined) return null;
  return {
    id: winner.id,
    label: winner.label,
    href: winner.href,
    ariaCurrent: "page",
  };
}

export type AdminShellState =
  /** Send the visitor to the authentication flow. */
  | { readonly kind: "redirect"; readonly reason: "unauthenticated"; readonly href: "/login" }
  /** Send a confirmed non-Platform-Admin to the access-scope page. */
  | { readonly kind: "redirect"; readonly reason: "denied"; readonly href: "/no-access" }
  /** Access could not be verified: render the retry state, never redirect. */
  | { readonly kind: "unavailable" }
  /** Render the Admin workspace around the page. */
  | { readonly kind: "workspace" };

/**
 * Map the shared authorization decision onto what the shell does about it.
 *
 * Exhaustive over `AdminAccessDecision` with no default branch, so a new outcome
 * cannot be silently rendered as a workspace. The unavailable state is the only
 * outcome without a redirect target: an outage must not become `/no-access`.
 */
export function adminShellState(decision: AdminAccessDecision): AdminShellState {
  switch (decision.kind) {
    case "unauthenticated":
      return { kind: "redirect", reason: "unauthenticated", href: "/login" };
    case "forbidden":
      return { kind: "redirect", reason: "denied", href: "/no-access" };
    case "unavailable":
      return { kind: "unavailable" };
    case "authorized":
      return { kind: "workspace" };
  }
}