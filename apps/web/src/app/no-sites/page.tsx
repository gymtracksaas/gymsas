import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { RecoveryFrame } from "@/components/recovery-frame";
import { PersonalProfileDialog } from "@/components/personal-profile-dialog";
import { ProfileSession } from "@/components/profile-session";
import { StateCardView } from "@/components/state-card";
import { Button } from "@/components/ui/button";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import {
  getWorkspaceBootstrap,
  isSessionInvalidated,
  SESSION_INVALIDATED_REAUTH_PATH,
} from "@/lib/api/workspace-bootstrap";
import { APP_EYEBROW, serviceProblemState } from "@/lib/ui/presentation";
import { noSitesState, organizationHref } from "@/lib/ui/staff-shell";
import {
  isGenuinelyUnassignedActiveManager,
  resolveStaffOrganization,
} from "@/lib/ui/staff-workspace-routing";

/**
 * A recovery page only for genuinely unassigned active Managers.
 * A suspended Manager's empty operational list is NOT evidence that their
 * historical records, membership or assignments are missing.
 * Every direct visit resolves fresh authenticated organization context.
 *
 * The two branches stay strictly apart. A service problem says the site check
 * failed and changes nothing; the recovery state below is about site scope only
 * and never reads as an outage.
 */
const NO_SITES_SERVICE_PROBLEM_TITLE = "Vérification des sites temporairement indisponible";

export const dynamic = "force-dynamic";

interface NoSitesSearchParams {
  organization?: string | string[];
}

export default async function NoSitesPage({
  searchParams,
}: {
  searchParams: Promise<NoSitesSearchParams>;
}) {
  const result = await getWorkspaceBootstrap();

  if (isSessionInvalidated(result)) redirect(SESSION_INVALIDATED_REAUTH_PATH);
  if (result.kind === "credential_required") redirect("/start");
  if (result.kind === "first_site_required") redirect("/onboarding/first-site");
  if (result.kind !== "ready") {
    if (result.kind === "unauthenticated") redirect("/login");
    if (result.kind === "denied") redirect("/no-access");
    return (
      <RecoveryFrame eyebrow={APP_EYEBROW}>
        <StateCardView
          headingId="no-sites-state"
          headingLevel={1}
          state={serviceProblemState("sites", NO_SITES_SERVICE_PROBLEM_TITLE)}
        />
      </RecoveryFrame>
    );
  }

  const selection = resolveStaffOrganization(
    result.context.organizations,
    (await searchParams).organization,
  );
  if (selection.kind === "no-membership") redirect("/no-access");
  if (selection.kind === "choose") redirect("/select-organization");
  if (selection.kind === "invalid") {
    if (result.context.organizations.length > 1) redirect("/select-organization");
    redirect("/dashboard");
  }

  const organization = selection.organization;
  if (!isGenuinelyUnassignedActiveManager(organization)) {
    redirect(organizationHref(organization.id));
  }

  const screen = noSitesState();
  const revision = (await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null;
  return (
    <RecoveryFrame eyebrow={screen.eyebrow} lead={screen.lead}>
      <StateCardView headingId="no-sites-recovery" headingLevel={1} state={screen.state} />
      <div className="mt-4">
        <ActionLink emphasis="primary" href={organizationHref(organization.id)}>
          Retour à l’espace de la salle
        </ActionLink>
        <ProfileSession revision={revision}><PersonalProfileDialog email={result.context.user.email ?? "Compte Gymtrack"} photoVersion={result.context.user.photoVersion ?? null}>
          <Button className="ml-3 min-h-11" type="button" variant="outline">Mon profil</Button>
        </PersonalProfileDialog></ProfileSession>
      </div>
    </RecoveryFrame>
  );
}
