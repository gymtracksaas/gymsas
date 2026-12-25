import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { roleFailureMessage } from "../contracts";
import { WorkspaceScopeClear } from "../../_components/dashboard-shell";

export function RolesFailure({ embedded = false, failure }: { embedded?: boolean; failure: CustomerFailure }) {
  const auth = failure === "unauthenticated";
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen embedded={embedded}
      eyebrow={APP_EYEBROW}
      title="Rôles indisponibles"
      lead={roleFailureMessage(failure)}
      width="wide"
    >
      <div className="flex flex-col gap-3 sm:flex-row">
        <ActionLink emphasis="primary" href={auth ? "/login" : "/dashboard"}>
          {auth ? "Se connecter" : "Retour au tableau de bord"}
        </ActionLink>
        <ActionLink emphasis="secondary" href="/select-organization">
          Changer d’organisation
        </ActionLink>
      </div>
    </AppScreen>
    </>
  );
}
