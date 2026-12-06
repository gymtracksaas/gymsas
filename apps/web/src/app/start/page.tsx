import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { ActionLink, ActionRow, LogoutForm } from "@/components/actions";
import {
  getWorkspaceBootstrap,
  isSessionInvalidated,
  SESSION_INVALIDATED_REAUTH_PATH,
} from "@/lib/api/workspace-bootstrap";
import { toStartRoutingContext } from "@/lib/auth/start-routing";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import StartRouter from "./start-router";
import { PasswordChangeForm } from "./password-change-form";

/**
 * Canonical post-authentication decision route (GYM-31).
 *
 * Server component. It resolves the verified access context and passes down a
 * deliberately minimal projection — a status, a boolean, and a count — via
 * `StartRouter`. No organization name, id, or email crosses into client props,
 * and no invitation token can: pending invitation state is browser-only and is
 * read by the client component, never by this server component.
 *
 * `force-dynamic` because the result depends on the request-scoped Supabase
 * session and must never be cached or prerendered.
 */
export const dynamic = "force-dynamic";

export default async function StartPage() {
  const bootstrap = await getWorkspaceBootstrap(true);
  if (isSessionInvalidated(bootstrap)) redirect(SESSION_INVALIDATED_REAUTH_PATH);
  if (bootstrap.kind === "credential_required") {
    const status = bootstrap.status;
    const state = status.credentialState;
    const reconcile = status.nextStep === "reconcile_password_change";
    const expiredAt = status.expiresAt
      ? new Date(status.expiresAt).toLocaleString("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })
      : null;
    return (
      <StartFrame
        eyebrow={APP_EYEBROW}
        lead="This account must complete credential onboarding before opening any Gymtrack workspace."
        title={state === "change_required" ? reconcile ? "Confirm your password change" : "Credential onboarding" : state === "expired" ? "Temporary password expired" : state === "superseded" ? "Credential replaced" : "Credential access revoked"}
      >
        {state === "change_required" && (status.canChangePassword || reconcile) ? (
          <div className="rounded-2xl border border-border bg-card p-5 sm:p-6">
            <p className="text-[15px] leading-relaxed text-muted-foreground">
              {reconcile
                ? "An earlier password update is awaiting confirmation. Confirming checks that update without setting another password. If you signed out, use your current credential to sign in; contact a Platform Admin if it is uncertain."
                : `Change the password before ${expiredAt ?? "the 72-hour window ends"}.`}

            </p>
            <div className="mt-6">
              <PasswordChangeForm mode={reconcile ? "resume" : "change"} />
            </div>
          </div>
        ) : (
          <div
            className={`rounded-2xl border bg-card p-5 sm:p-6 ${
              state === "expired" ? "border-warning-border/70" : "border-danger-border/70"
            }`}
          >
            <p className="text-[15px] leading-relaxed text-muted-foreground">
              {state === "expired"
                ? `This credential expired${expiredAt ? ` on ${expiredAt} UTC` : ""}. Business access stays locked until a Platform Admin explicitly reissues it.`
                : state === "superseded"
                  ? "This credential was replaced while a delivery or recovery was being reconciled. A Platform Admin must issue a current credential before access can continue."
                  : "A Platform Admin must review and reissue this credential before access can continue."}
            </p>
            <div className="mt-6">
              <LogoutForm label="Sign out" />
            </div>
          </div>
        )}
      </StartFrame>
    );
  }
  if (bootstrap.kind === "unavailable" && !bootstrap.onboardingVerified) {
    return (
      <StartFrame
        eyebrow={APP_EYEBROW}
        lead="Gymtrack could not verify credential status."
        title="Workspace unavailable"
      >
        <div className="rounded-2xl border border-warning-border/70 bg-card p-5 sm:p-6">
          <p className="text-[15px] leading-relaxed text-muted-foreground">
            Try again in a moment. No workspace decision was made.
          </p>
          <ActionRow>
            <ActionLink emphasis="primary" href="/start">
              Try again
            </ActionLink>
          </ActionRow>
        </div>
      </StartFrame>
    );
  }
  if (bootstrap.kind === "first_site_required") {
    redirect("/onboarding/first-site");
  }
  const context = toStartRoutingContext(
    bootstrap.kind === "ready"
      ? { ok: true, context: bootstrap.context }
      : { ok: false, reason: bootstrap.kind === "denied" ? "forbidden" : bootstrap.kind },
  );
  return (
    <StartFrame
      eyebrow={APP_EYEBROW}
      lead="Gymtrack decides which workspace to open from this account and this browser."
      title="Choosing your workspace"
    >
      <StartRouter context={context} />
    </StartFrame>
  );
}

/**
 * Centred identity/recovery frame, presentation only.
 *
 * Route-local, mirroring `/no-access`, so this screen can use the workspace's
 * semantic dark surface (`bg-background` / `text-foreground` /
 * `text-muted-foreground`) without changing the shared non-dashboard shell other
 * screens still use. It keeps the same contract: one `main`, one capped column
 * and one page heading.
 */
function StartFrame({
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
        <h1 className="mt-5 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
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
