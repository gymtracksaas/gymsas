import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { StateCardView } from "@/components/state-card";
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
  return (
    <RecoveryFrame eyebrow={screen.eyebrow} lead={screen.lead}>
      <StateCardView headingId="no-sites-recovery" headingLevel={1} state={screen.state} />
      <div className="mt-4">
        <ActionLink emphasis="primary" href={organizationHref(organization.id)}>
          Retour à l’espace de la salle
        </ActionLink>
      </div>
    </RecoveryFrame>
  );
}

/**
 * Centred identity/recovery frame, presentation only.
 *
 * Route-local mirror of `/no-access`'s frame so this screen can use the
 * workspace's semantic dark surface (`bg-background` / `text-foreground` /
 * `text-muted-foreground`) without changing the shared non-dashboard shell
 * other screens still use. It keeps the same contract: one `main`, one capped
 * column and the state card's own `h1`.
 */
function RecoveryFrame({
  eyebrow,
  lead,
  children,
}: {
  eyebrow: string;
  lead?: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-screen flex-col justify-center bg-background px-4 py-10 text-foreground sm:px-6 sm:py-14">
      <div className="mx-auto w-full max-w-2xl">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="h-px w-8 shrink-0 bg-primary"
          />
          <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
            {eyebrow}
          </p>
        </div>
        {lead ? (
          <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground sm:text-base">
            {lead}
          </p>
        ) : null}
        <div className={lead ? "mt-6" : "mt-5"}>{children}</div>
      </div>
    </main>
  );
}
