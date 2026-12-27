import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { RecoveryFrame } from "@/components/recovery-frame";
import { PersonalProfileDialog } from "@/components/personal-profile-dialog";
import { ProfileSession } from "@/components/profile-session";
import { Button } from "@/components/ui/button";
import { StateCardView } from "@/components/state-card";
import { getRequestAuth } from "@/lib/api/auth";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import {
  getWorkspaceBootstrap,
  isSessionInvalidated,
  SESSION_INVALIDATED_REAUTH_PATH,
} from "@/lib/api/workspace-bootstrap";
import { APP_EYEBROW, serviceProblemState } from "@/lib/ui/presentation";
import { noAccessState } from "@/lib/ui/staff-shell";

/**
 * Shown to authenticated users with no staff membership in any
 * organization. This is an access-scope state, not an auth failure: the
 * visitor is signed in, they simply are not staff anywhere yet.
 *
 * The two branches stay strictly apart. A service problem is retryable and says
 * that access has not changed; the terminal state below is neutral-toned, says
 * the account has no workspace, and never reads as an outage.
 */

/** Certified outage headline; an outage is never rendered as "no access". */
const NO_ACCESS_SERVICE_PROBLEM_TITLE = "Vérification de l’accès temporairement indisponible";

export const dynamic = "force-dynamic";

export default async function NoAccessPage() {
  const result = await getWorkspaceBootstrap();

  if (isSessionInvalidated(result)) redirect(SESSION_INVALIDATED_REAUTH_PATH);
  if (result.kind === "credential_required") redirect("/start");
  if (result.kind === "first_site_required") redirect("/onboarding/first-site");
  if (result.kind !== "ready") {
    if (result.kind === "unauthenticated") redirect("/login");
    if (result.kind === "unavailable") {
      return (
        <RecoveryFrame eyebrow={APP_EYEBROW}>
          <StateCardView
            headingId="no-access-state"
            headingLevel={1}
            state={serviceProblemState("access", NO_ACCESS_SERVICE_PROBLEM_TITLE)}
          />
        </RecoveryFrame>
      );
    }
    // "forbidden" agrees with this page: no usable staff access.
  }

  const screen = noAccessState();
  const auth = await getRequestAuth();
  if (auth.failure) {
    return <RecoveryFrame eyebrow={APP_EYEBROW}>
      <StateCardView headingId="no-access-state" headingLevel={1} state={serviceProblemState("access", NO_ACCESS_SERVICE_PROBLEM_TITLE)} />
    </RecoveryFrame>;
  }
  if (!auth.user || !auth.accessToken) redirect("/login");
  const revision = (await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null;

  return (
    <ProfileSession revision={revision}><RecoveryFrame eyebrow={screen.eyebrow} lead={screen.lead}>
      <StateCardView
        headingId="no-access-recovery"
        headingLevel={1}
        state={screen.state}
      />
      <PersonalProfileDialog email={auth.user.email ?? "Compte Gymtrack"}>
        <Button className="mt-4 min-h-11" type="button" variant="outline">Mon profil</Button>
      </PersonalProfileDialog>
    </RecoveryFrame></ProfileSession>
  );
}
