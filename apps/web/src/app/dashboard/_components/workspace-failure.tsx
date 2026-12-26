import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { WorkspaceScopeClear } from "./dashboard-shell";

export function WorkspaceFailure({ clearHref, embedded, failure, inDialog = false, message, title }: {
  clearHref?: string;
  embedded?: boolean;
  failure: CustomerFailure;
  inDialog?: boolean;
  message: string;
  title: string;
}) {
  const auth = failure === "unauthenticated";
  return (
    <>
      {inDialog && failure === "unavailable" ? null : <WorkspaceScopeClear />}
      <AppScreen embedded={embedded} eyebrow={APP_EYEBROW} title={title} lead={message} width="wide">
        <div className="flex flex-col gap-3 sm:flex-row">
          <ActionLink emphasis="primary" href={auth ? "/login" : "/dashboard"}>{auth ? "Se connecter" : "Retour au tableau de bord"}</ActionLink>
          {clearHref && !auth ? <ActionLink emphasis="secondary" href={clearHref}>Réinitialiser</ActionLink> : null}
          <ActionLink emphasis="secondary" href="/select-organization">Changer d’organisation</ActionLink>
        </div>
      </AppScreen>
    </>
  );
}
