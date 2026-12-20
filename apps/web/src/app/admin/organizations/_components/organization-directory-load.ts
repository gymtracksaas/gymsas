import {
  describeAdminOwnerState,
  describeAdminSetupState,
  describeAdminSiteState,
  loadAdminOrganizationOverviews,
  type AdminOrganizationOverview,
} from "@/lib/api/admin";

import type {
  OrganizationDirectoryLoad,
  OrganizationDirectoryRequest,
  OrganizationDirectoryRow,
} from "./organization-directory.ts";

export async function loadOrganizationDirectory(
  { page, query, status }: OrganizationDirectoryRequest,
): Promise<OrganizationDirectoryLoad | { readonly kind: "unauthenticated"; readonly code?: string }> {
  const state = await loadAdminOrganizationOverviews({}, page, {
    query,
    status: status === "all" ? undefined : status,
  });
  if (state.kind === "unauthenticated" || state.kind === "unavailable") return state;
  return { kind: "loaded", rows: state.overviews.map(toOrganizationDirectoryRow), page: state.page, hasMore: state.hasMore };
}

function toOrganizationDirectoryRow(
  overview: AdminOrganizationOverview,
): OrganizationDirectoryRow {
  const { organization, readiness, invitations } = overview;

  const ownerState = describeAdminOwnerState(readiness, invitations);
  const setupState = describeAdminSetupState(readiness);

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
    detailIssue: null,
  };
}
