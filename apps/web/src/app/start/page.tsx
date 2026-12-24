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
      ? new Date(status.expiresAt).toLocaleString("fr-MA", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })
      : null;
    return (
      <StartFrame
        eyebrow={APP_EYEBROW}
        lead="Terminez cette étape avant d’ouvrir un espace Gymtrack."
        title={state === "change_required" ? reconcile ? "Confirmez le changement de votre mot de passe" : "Choisissez votre mot de passe" : state === "expired" ? "Mot de passe temporaire expiré" : state === "superseded" ? "Mot de passe temporaire remplacé" : "Accès révoqué"}
      >
        {state === "change_required" && (status.canChangePassword || reconcile) ? (
          <div className="rounded-2xl border border-border bg-card p-5 sm:p-6">
            <PasswordChangeForm
              intro={
                reconcile
                  ? "Un changement de mot de passe attend une confirmation. La confirmation vérifie ce changement sans définir un autre mot de passe. Si vous vous êtes déconnecté, utilisez votre mot de passe actuel ; en cas de doute, contactez un administrateur de la plateforme."
                  : `Changez le mot de passe avant ${expiredAt ? `le ${expiredAt} UTC` : "la fin du délai de 72 heures"}.`
              }
              mode={reconcile ? "resume" : "change"}
            />
          </div>
        ) : (
          <div
            className={`rounded-2xl border bg-card p-5 sm:p-6 ${
              state === "expired" ? "border-warning-border/70" : "border-danger-border/70"
            }`}
          >
            <p className="text-[15px] leading-relaxed text-muted-foreground">
              {state === "expired"
                ? `Ce mot de passe temporaire a expiré${expiredAt ? ` le ${expiredAt} UTC` : ""}. L’accès reste bloqué tant qu’un administrateur de la plateforme n’en a pas envoyé un nouveau.`
                : state === "superseded"
                  ? "Ce mot de passe temporaire a été remplacé pendant la vérification d’un envoi ou d’une récupération. Un administrateur de la plateforme doit en envoyer un nouveau avant que vous puissiez continuer."
                  : "Un administrateur de la plateforme doit vérifier ce mot de passe temporaire et en envoyer un nouveau avant que vous puissiez continuer."}
            </p>
            <div className="mt-6">
              <LogoutForm label="Se déconnecter" />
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
        lead="Gymtrack n’a pas pu vérifier l’état de votre mot de passe."
        title="Espace indisponible"
      >
        <div className="rounded-2xl border border-warning-border/70 bg-card p-5 sm:p-6">
          <p className="text-[15px] leading-relaxed text-muted-foreground">
            Réessayez dans un instant. Aucun espace n’a été choisi.
          </p>
          <ActionRow>
            <ActionLink emphasis="primary" href="/start">
              Réessayer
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
      lead="Gymtrack choisit l’espace à ouvrir selon ce compte et ce navigateur."
      title="Choix de votre espace"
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
