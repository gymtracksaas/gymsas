import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { memberFailureMessage } from "../contracts";
import { WorkspaceScopeClear } from "../../_components/dashboard-shell";

export function MemberFailure({ clearHref, embedded = false, failure }: { clearHref?: string; embedded?: boolean; failure: CustomerFailure }) {
  const auth = failure === "unauthenticated";
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen embedded={embedded} eyebrow={APP_EYEBROW} title="Membres indisponibles" lead={memberFailureMessage(failure)} width="wide">
      <div className="flex flex-col gap-3 sm:flex-row">
        <ActionLink emphasis="primary" href={auth ? "/login" : "/dashboard"}>{auth ? "Se connecter" : "Retour au tableau de bord"}</ActionLink>
        {clearHref && !auth ? <ActionLink emphasis="secondary" href={clearHref}>Réinitialiser</ActionLink> : null}
        <ActionLink emphasis="secondary" href="/select-organization">Changer d’organisation</ActionLink>
      </div>
    </AppScreen>
    </>
  );
}
