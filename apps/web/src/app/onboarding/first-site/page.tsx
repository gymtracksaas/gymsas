import { onboardingLinkClass } from "@/components/ui/link-styles";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { LogoutForm } from "@/components/actions";
import { RecoveryFrame } from "@/components/recovery-frame";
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
      <RecoveryFrame eyebrow="Gymtrack" title="Reconnectez-vous" lead="Votre session ne permet plus d’ouvrir la configuration.">
        <p className="text-muted-foreground">Déconnectez-vous, puis connectez-vous avec votre mot de passe actuel pour continuer.</p>
        <div className="mt-5"><LogoutForm label="Se déconnecter" /></div>
      </RecoveryFrame>
    );
  }
  if (result.kind === "loaded" && result.status.state === "completed")
    redirect("/dashboard");
  return (
    <RecoveryFrame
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
    </RecoveryFrame>
  );
}
