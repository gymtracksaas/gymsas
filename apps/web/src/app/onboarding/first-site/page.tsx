import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { LogoutForm } from "@/components/actions";
import { getFirstSite } from "@/lib/api/first-site";
import { FirstSiteForm } from "./first-site-form";

const blockedMessages = {
  hold: "Organization setup is on hold. A Platform Admin must review and resume it before you create a site.",
  owner_count: "Activation requires exactly one active Owner. A Platform Admin must review the organization memberships.",
  site_exists: "This organization already has a site. A Platform Admin must review setup before activation.",
  already_completed: "Setup was already completed with different details. Check setup status to open your workspace.",
};

const LINK_CLASS =
  "inline-flex items-center font-semibold text-emerald-400 underline decoration-emerald-400/40 underline-offset-4 transition-colors hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background";

export const dynamic = "force-dynamic";

export default async function FirstSitePage() {
  const result = await getFirstSite();
  if (result.kind === "unauthenticated") {
    return (
      <OnboardingFrame eyebrow="Gymtrack" title="Sign in again" lead="Your session can no longer open setup.">
        <p className="text-muted-foreground">Sign out, then sign in with your current password to continue.</p>
        <div className="mt-5"><LogoutForm label="Sign out" /></div>
      </OnboardingFrame>
    );
  }
  if (result.kind === "loaded" && result.status.state === "completed")
    redirect("/dashboard");
  return (
    <OnboardingFrame
      eyebrow="Gymtrack"
      title="Create your first site"
      lead="Complete your organization setup."
    >
      {result.kind === "loaded" && result.status.state === "ready" ? (
        <FirstSiteForm timezone={result.status.timezone} sessionRevision={(await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null} />
      ) : (
        <div className="rounded-2xl border border-border bg-card p-5 sm:p-6">
          <p
            className="text-[15px] leading-relaxed text-muted-foreground"
            role="status"
          >
            {result.kind === "unavailable"
              ? "Setup status is unavailable. Try again; no setup decision was made."
              : result.kind === "loaded" && result.status.state === "blocked"
                ? blockedMessages[result.status.reason]
                : result.kind === "denied" && result.credentialReview
                  ? "Credential onboarding must be reviewed before first-site setup."
                  : "First-site access could not be confirmed. A Platform Admin must review this account's provisioning record."}
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
            {result.kind === "denied" && result.credentialReview ? (
              <a className={LINK_CLASS} href="/start">
                Review credential onboarding
              </a>
            ) : result.kind === "unavailable" ? (
              <a className={LINK_CLASS} href="/onboarding/first-site">
                Try again
              </a>
            ) : null}
            <LogoutForm label="Sign out" />
          </div>
        </div>
      )}
    </OnboardingFrame>
  );
}

/**
 * Centred onboarding frame, presentation only.
 *
 * Route-local so this identity/setup screen can opt into the semantic dark
 * surface (`bg-background` / `text-foreground` / `text-muted-foreground`) without
 * changing the shared non-dashboard shell the other screens still use. It mirrors
 * the `/no-access` recovery frame: one `main`, one capped readable column, and no
 * staff sidebar.
 */
function OnboardingFrame({
  eyebrow,
  title,
  lead,
  children,
}: {
  eyebrow: string;
  title: string;
  lead?: string;
  children: ReactNode;
}) {
  return (
    <main className="dark flex min-h-screen flex-col justify-center bg-background px-4 py-10 text-foreground sm:px-6 sm:py-14">
      <div className="mx-auto w-full max-w-2xl">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="h-px w-8 shrink-0 bg-emerald-400" />
          <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">
            {eyebrow}
          </p>
        </div>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
          {title}
        </h1>
        {lead ? (
          <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground sm:text-base">
            {lead}
          </p>
        ) : null}
        <div className="mt-8">{children}</div>
      </div>
    </main>
  );
}
