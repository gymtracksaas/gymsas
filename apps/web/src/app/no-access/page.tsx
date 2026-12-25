import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { StateCardView } from "@/components/state-card";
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

  return (
    <RecoveryFrame eyebrow={screen.eyebrow} lead={screen.lead}>
      <StateCardView
        headingId="no-access-recovery"
        headingLevel={1}
        state={screen.state}
      />
      <Link className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-border px-4 font-medium no-underline hover:bg-muted/50" href="/profile" prefetch={false}>Mon profil</Link>
    </RecoveryFrame>
  );
}

/**
 * Centred identity/recovery frame, presentation only.
 *
 * Route-local so this screen can use the workspace's semantic dark surface
 * (`bg-background` / `text-foreground` / `text-muted-foreground`) without
 * changing the shared non-dashboard shell other screens still use. It keeps the
 * same contract: one `main`, one capped column and the state card's own `h1`.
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
