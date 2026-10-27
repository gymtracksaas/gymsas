import { redirect } from "next/navigation";
import { AppScreen } from "@/components/app-screen";
import { LogoutForm } from "@/components/actions";
import { getCredentialOnboarding } from "@/lib/api/credential-onboarding";
import { getMeContext } from "@/lib/api/me-context";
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
  const onboarding = await getCredentialOnboarding();
  if (onboarding.kind === "loaded" && ["change_required", "expired", "revoked", "superseded"].includes(onboarding.status.credentialState)) {
    const state = onboarding.status.credentialState;
    const reconcile = onboarding.status.nextStep === "reconcile_password_change";
    const expiredAt = onboarding.status.expiresAt
      ? new Date(onboarding.status.expiresAt).toLocaleString("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })
      : null;
    return (
      <AppScreen
        eyebrow={APP_EYEBROW}
        lead="This account must complete credential onboarding before opening any Gymtrack workspace."
        title={state === "change_required" ? reconcile ? "Confirm your password change" : "Credential onboarding" : state === "expired" ? "Temporary password expired" : state === "superseded" ? "Credential replaced" : "Credential access revoked"}
        width="wide"
      >
        {state === "change_required" && (onboarding.status.canChangePassword || reconcile) ? (
          <div className="space-y-5">
            <p className="text-sm leading-relaxed text-slate-300">
              {reconcile
                ? "An earlier password update is awaiting confirmation. Confirming checks that update without setting another password. If you signed out, use your current credential to sign in; contact a Platform Admin if it is uncertain."
                : `Change the password before ${expiredAt ?? "the 72-hour window ends"}.`}

            </p>
            <PasswordChangeForm mode={reconcile ? "resume" : "change"} />
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed text-slate-300">
              {state === "expired"
                ? `This credential expired${expiredAt ? ` on ${expiredAt} UTC` : ""}. Business access stays locked until a Platform Admin explicitly reissues it.`
                : state === "superseded"
                  ? "This credential was replaced while a delivery or recovery was being reconciled. A Platform Admin must issue a current credential before access can continue."
                  : "A Platform Admin must review and reissue this credential before access can continue."}
            </p>
            <LogoutForm label="Sign out" />
          </div>
        )}
      </AppScreen>
    );
  }
  if (onboarding.kind === "unavailable") {
    return (
      <AppScreen eyebrow={APP_EYEBROW} lead="Gymtrack could not verify credential status." title="Workspace unavailable" width="wide">
        <p className="text-sm text-slate-300">Try again in a moment. No workspace decision was made.</p>
        <a className="mt-4 inline-flex rounded-lg border border-slate-600 px-4 py-2 font-semibold text-white" href="/start">Try again</a>
      </AppScreen>
    );
  }
  if (onboarding.kind === "loaded" && onboarding.status.nextStep === "create_first_site") {
    redirect("/onboarding/first-site");
  }
  const context = toStartRoutingContext(await getMeContext());
  return (
    <AppScreen
      eyebrow={APP_EYEBROW}
      lead="Gymtrack decides which workspace to open from this account and this browser."
      title="Choosing your workspace"
      width="wide"
    >
      <StartRouter context={context} />
    </AppScreen>
  );
}
