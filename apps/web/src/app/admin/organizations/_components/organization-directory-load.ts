import {
  describeAdminOwnerState,
  describeAdminSetupState,
  describeAdminSiteState,
  loadAdminOrganizationOverviews,
  type AdminOrganizationOverview,
} from "@/lib/api/admin";

import type {
  OrganizationDirectoryLoad,
  OrganizationDirectoryRow,
} from "./organization-directory.ts";

/**
 * Server-side projection for the organization directory (GYM-32).
 *
 * This is the only place that turns `loadAdminOrganizationOverviews()` into
 * rows. It is a thin adapter and deliberately holds no decision: the
 * unavailable/empty distinction, the copy for each state and the filters all
 * live in `organization-directory.ts`, where the unit tests can reach them.
 *
 * It is not directly unit-testable, because reaching the canonical helpers
 * requires the `@/lib/api/admin` module, which the Node type-stripping test
 * runner cannot resolve. `organization-directory-architecture.test.mjs` asserts
 * the two properties that matter at this boundary instead:
 *
 *   - the API's own lifecycle and readiness vocabulary is what fills a row, so
 *     no business rule is restated here;
 *   - a `unavailable` load is passed straight through and never turned into an
 *     empty row set.
 */
export async function loadOrganizationDirectory(): Promise<OrganizationDirectoryLoad> {
  const state = await loadAdminOrganizationOverviews();

  // Forwarded verbatim. The `unavailable` branch has no fallback that could
  // present an outage as "no organizations yet".
  if (state.kind === "unavailable") {
    return { kind: "unavailable", message: state.message };
  }

  return { kind: "loaded", rows: state.overviews.map(toOrganizationDirectoryRow) };
}

function toOrganizationDirectoryRow(
  overview: AdminOrganizationOverview,
): OrganizationDirectoryRow {
  const { organization, sites, readiness, invitations, partialFailureMessage } = overview;

  // Each summary depends on a sub-request that may have failed on its own, so
  // each is resolved independently and degrades to `null` — an explicit
  // "Unavailable" cell — rather than to a zero.
  const ownerState = readiness && invitations ? describeAdminOwnerState(readiness, invitations) : null;
  const setupState = readiness ? describeAdminSetupState(readiness) : null;

  return {
    id: organization.id,
    name: organization.name,
    slug: organization.slug,
    status: organization.status,
    timezone: organization.timezone,
    sites: sites ? describeAdminSiteState(sites.length) : null,
    owner: ownerState
      ? {
          label: ownerState.label,
          detail: ownerState.kind === "invitation_pending" ? ownerState.targetEmail : null,
        }
      : null,
    setup: setupState
      ? {
          label: setupState.label,
          ready: setupState.ready,
          requirements: setupState.requirements,
        }
      : null,
    detailIssue: partialFailureMessage,
  };
}