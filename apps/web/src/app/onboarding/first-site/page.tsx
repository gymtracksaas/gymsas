import { onboardingLinkClass } from "@/components/ui/link-styles";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { LogoutForm } from "@/components/actions";
import { getFirstSite } from "@/lib/api/first-site";
import { FirstSiteForm } from "./first-site-form";

const blockedMessages = {
  hold: "La configuration de la salle est en pause. Un administrateur de la plateforme doit la vérifier et la reprendre avant que vous puissiez créer un site.",
  owner_count: "L’activation demande un seul propriétaire actif. Un administrateur de la plateforme doit vérifier les accès de la salle.",
  site_exists: "Cette salle a déjà un site. Un administrateur de la plateforme doit vérifier la configuration avant l’activation.",
  already_completed: "La configuration a déjà été terminée avec d’autres informations. Vérifiez son état pour ouvrir votre espace.",
};

export const dynamic = "force-dynamic";

export default async function FirstSitePage() {
  const result = await getFirstSite();
  if (result.kind === "unauthenticated") {
    return (
      <OnboardingFrame eyebrow="Gymtrack" title="Reconnectez-vous" lead="Votre session ne permet plus d’ouvrir la configuration.">
        <p className="text-muted-foreground">Déconnectez-vous, puis connectez-vous avec votre mot de passe actuel pour continuer.</p>
        <div className="mt-5"><LogoutForm label="Se déconnecter" /></div>
      </OnboardingFrame>
    );
  }
  if (result.kind === "loaded" && result.status.state === "completed")
    redirect("/dashboard");
  return (
    <OnboardingFrame
      eyebrow="Gymtrack"
      title="Créez votre premier site"
      lead="Terminez la configuration de votre salle."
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
              ? "L’état de la configuration est indisponible. Réessayez ; rien n’a été décidé."
              : result.kind === "loaded" && result.status.state === "blocked"
                ? blockedMessages[result.status.reason]
                : result.kind === "denied" && result.credentialReview
                  ? "La vérification de votre mot de passe doit être terminée avant de créer le premier site."
                  : "L’accès au premier site n’a pas pu être confirmé. Un administrateur de la plateforme doit vérifier la création de ce compte."}
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
            {result.kind === "denied" && result.credentialReview ? (
              <a className={onboardingLinkClass} href="/start">
                Vérifier mon mot de passe
              </a>
            ) : result.kind === "unavailable" ? (
              <a className={onboardingLinkClass} href="/onboarding/first-site">
                Réessayer
              </a>
            ) : null}
            <LogoutForm label="Se déconnecter" />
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
    <main className="flex min-h-screen flex-col justify-center bg-background px-4 py-10 text-foreground sm:px-6 sm:py-14">
      <div className="mx-auto w-full max-w-2xl">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="h-px w-8 shrink-0 bg-primary" />
          <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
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
