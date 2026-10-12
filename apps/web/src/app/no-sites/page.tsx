import { redirect } from "next/navigation";

import { AppScreen } from "@/components/app-screen";
import { StateCardView } from "@/components/state-card";
import { getMeContext } from "@/lib/api/me-context";
import { APP_EYEBROW, serviceProblemState } from "@/lib/ui/presentation";
import { noSitesState, shouldShowNoSitesRecovery } from "@/lib/ui/staff-shell";

/**
 * Shown only to active managers whose context contains no site assignments.
 * They are authenticated staff, but there is no site scope to operate in.
 *
 * Kept distinct from `/no-access`: this visitor DOES belong to organizations,
 * they simply have no site to work in yet, and the copy says so.
 */

/** Certified outage headline; a service problem is never "no sites". */
const NO_SITES_SERVICE_PROBLEM_TITLE = "Site check is temporarily unavailable";

export const dynamic = "force-dynamic";

export default async function NoSitesPage({
  searchParams,
}: {
  searchParams: Promise<{ organization?: string | string[] }>;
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

  if (result.context.organizations.length === 0) redirect("/no-access");

  const params = await searchParams;
  const requestedOrganization = typeof params.organization === "string" ? params.organization : undefined;
  const organization = requestedOrganization
    ? result.context.organizations.find((item) => item.id.toLowerCase() === requestedOrganization.toLowerCase())
    : result.context.organizations.length === 1 ? result.context.organizations[0] : undefined;
  if (!organization) redirect("/select-organization");
  if (!shouldShowNoSitesRecovery(organization)) {
    redirect(`/dashboard?organization=${encodeURIComponent(organization.id)}`);
  }
  const plansHref = `/dashboard/plans?organization=${encodeURIComponent(organization.id)}`;
  const screen = noSitesState(plansHref);

  return (
    <AppScreen eyebrow={screen.eyebrow} lead={screen.lead} width="wide">
      <StateCardView headingId="no-sites-recovery" headingLevel={1} state={screen.state} />
    </AppScreen>
  );
}
