import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { RetryLedger } from "../payments/ledger-retry";

export function ReportUnavailable({ href, denied = false, retry = false }: { href?: string; denied?: boolean; retry?: boolean }) {
  const lead = denied
    ? "Seul le propriétaire de la salle peut consulter le rapport mensuel."
    : retry
      ? "Le rapport n’a pas pu être chargé. Le mois et le site sont conservés."
      : "Ce mois, ce site ou cette liste n’existe pas dans le rapport.";
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen lang="fr-MA" eyebrow={APP_EYEBROW} title={denied ? "Accès refusé" : "Rapport indisponible"} lead={lead} width="wide">
        <div className="flex flex-wrap items-center gap-2">
          {retry ? <RetryLedger /> : null}
          {href ? <ActionLink emphasis="secondary" href={href}>Ouvrir le dernier rapport</ActionLink> : null}
          <ActionLink emphasis={retry ? "secondary" : "primary"} href="/dashboard">Retour au tableau de bord</ActionLink>
        </div>
      </AppScreen>
    </>
  );
}
