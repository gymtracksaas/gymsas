import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { StateCardView } from "@/components/state-card";
import { getMeContext } from "@/lib/api/me-context";
import { APP_EYEBROW, serviceProblemState } from "@/lib/ui/presentation";
import { noSitesState, organizationHref } from "@/lib/ui/staff-shell";
import {
  isGenuinelyUnassignedActiveManager,
  resolveStaffOrganization,
} from "@/lib/ui/staff-workspace-routing";

/**
 * Shown to managers whose membership has no active site assignments.
 * They are authenticated staff, but there is no site scope to operate in.
 *
 * Kept distinct from `/no-access`: this visitor DOES belong to organizations,
 * they simply have no site to work in yet, and the copy says so.
 */

/** Certified outage headline; a service problem is never "no sites". */
const NO_SITES_SERVICE_PROBLEM_TITLE = "Site check is temporarily unavailable";

export const dynamic = "force-dynamic";

interface NoSitesSearchParams {
  organization?: string | string[];
}

export default async function NoSitesPage({
  searchParams,
}: {
  searchParams: Promise<NoSitesSearchParams>;
}) {
  const result = await getMeContext();

  if (!result.ok) {
    if (result.reason === "unauthenticated") redirect("/login");
    if (result.reason === "forbidden") redirect("/no-access");
    return (
      <AppScreen eyebrow={APP_EYEBROW} width="wide">
        <StateCardView
          headingId="no-sites-state"
          headingLevel={1}
          state={serviceProblemState("sites", NO_SITES_SERVICE_PROBLEM_TITLE)}
        />
      </AppScreen>
    );
  }

  const organizations = result.context.organizations;
  const selection = resolveStaffOrganization(organizations, (await searchParams).organization);
  if (selection.kind === "no-membership") redirect("/no-access");
  if (selection.kind === "choose") redirect("/select-organization");
  if (selection.kind === "invalid") {
    if (organizations.length > 1) redirect("/select-organization");
    redirect("/dashboard");
  }

  const organization = selection.organization;
  if (!isGenuinelyUnassignedActiveManager(organization)) {
    redirect(organizationHref(organization.id));
  }

  const screen = noSitesState();

  return (
    <AppScreen eyebrow={screen.eyebrow} lead={screen.lead} width="wide">
      <StateCardView headingId="no-sites-recovery" headingLevel={1} state={screen.state} />
      <div className="mt-4">
        <ActionLink emphasis="primary" href={organizationHref(organization.id)}>
          Return to organization workspace
        </ActionLink>
      </div>
    </AppScreen>
  );
}
