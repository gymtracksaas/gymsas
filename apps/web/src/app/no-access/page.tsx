import { redirect } from "next/navigation";

import { AppScreen } from "@/components/app-screen";
import { StateCardView } from "@/components/state-card";
import { getMeContext } from "@/lib/api/me-context";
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
const NO_ACCESS_SERVICE_PROBLEM_TITLE = "Access check is temporarily unavailable";

export const dynamic = "force-dynamic";

export default async function NoAccessPage() {
  const result = await getMeContext();

  if (!result.ok) {
    if (result.reason === "unauthenticated") redirect("/login");
    if (result.reason === "unavailable") {
      return (
        <AppScreen eyebrow={APP_EYEBROW} width="wide">
          <StateCardView
            headingId="no-access-state"
            headingLevel={1}
            state={serviceProblemState("access", NO_ACCESS_SERVICE_PROBLEM_TITLE)}
          />
        </AppScreen>
      );
    }
    // "forbidden" agrees with this page: no usable staff access.
  }

  const screen = noAccessState();

  return (
    <AppScreen eyebrow={screen.eyebrow} lead={screen.lead} width="wide">
      <StateCardView
        headingId="no-access-recovery"
        headingLevel={1}
        state={screen.state}
      />
    </AppScreen>
  );
}