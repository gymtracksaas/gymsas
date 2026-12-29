import {
  describeAdminOwnerState,
  describeAdminSetupState,
  describeAdminSiteState,
  formatAdminTimestamp,
  loadAdminOrganizationOverviews,
  type AdminOrganizationOverview,
} from "@/lib/api/admin";
import { dateInputValue, subscriptionDate } from "../../_components/subscription-text.ts";
import type {
  OrganizationDirectoryLoad,
  OrganizationDirectoryRequest,
  OrganizationDirectoryRow,
} from "./organization-directory.ts";

export async function loadOrganizationDirectory(
  { page, query, status, subscription = "all" }: OrganizationDirectoryRequest,
): Promise<OrganizationDirectoryLoad | { readonly kind: "unauthenticated"; readonly code?: string }> {
  const state = await loadAdminOrganizationOverviews({}, page, {
    query,
    status: status === "all" ? undefined : status,
    subscription: subscription === "all" ? undefined : subscription,
  });
  if (state.kind === "unauthenticated" || state.kind === "unavailable") return state;
  return { kind: "loaded", rows: state.overviews.map(toOrganizationDirectoryRow), page: state.page, hasMore: state.hasMore };
}

function formatMembersUsed(memberCount: number, memberLimit: number | null): string {
  return memberLimit === null ? String(memberCount) : `${memberCount} / ${memberLimit}`;
}

function toOrganizationDirectoryRow(
  overview: AdminOrganizationOverview,
): OrganizationDirectoryRow {
  const { organization, readiness, invitations, subscription, memberCount, lastActivityAt } = overview;
  const ownerState = describeAdminOwnerState(readiness, invitations);
  const setupState = describeAdminSetupState(readiness);
  const remaining = subscription?.state === "trial" && subscription.endsAt
    ? (Date.parse(dateInputValue(subscription.endsAt, organization.timezone)) - Date.parse(dateInputValue(new Date(), organization.timezone))) / 86400000
    : null;
  const detail = subscription?.convertedOn ? ` · Converted ${subscription.convertedOn}`
    : remaining === null ? "" : ` · ${remaining} days left`;

  return {
    id: organization.id,
    name: organization.name,
    slug: organization.slug,
    status: organization.status,
    timezone: organization.timezone,
    sites: describeAdminSiteState(readiness.siteCount),
    owner: {
      label: ownerState.label,
      detail: ownerState.kind === "invitation_pending" ? ownerState.targetEmail : null,
    },
    setup: {
      label: setupState.label,
      ready: setupState.ready,
      requirements: setupState.requirements,
    },
    plan: subscription
      ? { name: subscription.planName + detail, state: subscription.state, trial: subscription.trial }
      : null,
    membersUsed: formatMembersUsed(memberCount, subscription?.memberLimit ?? null),
    lastActivity: lastActivityAt ? formatAdminTimestamp(lastActivityAt) : null,
    endDate: subscription?.endsAt ? subscriptionDate(subscription.endsAt, organization.timezone) : null,
    detailIssue: null,
  };
}
