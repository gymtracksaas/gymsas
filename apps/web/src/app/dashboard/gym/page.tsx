import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { ReadOnlyNotice } from "../_components/record-ui";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedOwnerRead } from "../_lib/selected-organization";
import { RetryLedger } from "../payments/ledger-retry";
import { saveGymDetailsAction } from "./actions";
import { GYM_PATH, parseGymDetails } from "./contracts";
import { GymDetailsForm } from "./gym-details-form";
import { InsuranceForm } from "./insurance-form";
import { GymExportCard } from "./gym-export-card";
import { GymLogoField } from "./gym-logo-field";
import { ReopenSetupChecklistButton } from "./reopen-setup-checklist-button";

export const dynamic = "force-dynamic";

export default async function GymPage({
  searchParams,
}: {
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const { organization: requested } = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOwnerRead(requested, GYM_PATH, request, (organizationId) =>
    request({
      path: "/gym-details",
      organizationId,
      validateResponse: parseGymDetails,
      authorizeOrganization: (organization) => organization.role === "owner",
    }),
  );

  if ("failure" in selection) {
    const denied = selection.failure === "forbidden";
    if (denied && typeof requested === "string") {
      const refused = await resolveRefusedWorkspace(requested, request, selection);
      if (refused) {
        return (
          <WorkspaceRefusal
            organization={refused.organization}
            page="gym"
            title="Ma salle indisponible"
            workspace={refused.workspace}
          />
        );
      }
    }
    return <GymUnavailable denied={denied} />;
  }

  const { organization, organizationId, result } = selection;
  const readOnly = organization.status !== "active";

  return (
    <WorkspaceShell organization={organization} workspace={result.workspace}>
      <section aria-labelledby="gym-heading" className="flex max-w-2xl flex-col gap-5" lang="fr-MA">
        <PageHeader
          description="Modifiez le nom, le téléphone, l’adresse et le logo de votre salle."
          headingId="gym-heading"
          title="Ma salle"
        />
        {readOnly ? <ReadOnlyNotice>Cette salle est en lecture seule.</ReadOnlyNotice> : null}
        <GymLogoField
          key={`logo-${organizationId}`}
          logoVersion={result.data.logoVersion}
          organizationId={organizationId}
          organizationName={result.data.name}
          readOnly={readOnly}
        />
        <GymDetailsForm
          initial={result.data}
          key={`details-${organizationId}`}
          organizationId={organizationId}
          readOnly={readOnly}
          saveAction={saveGymDetailsAction}
        />
        {result.data.insurance ? <InsuranceForm key={`insurance-${organizationId}`} initial={result.data.insurance} organizationId={organizationId} readOnly={readOnly} /> : null}
        <Card aria-labelledby="gym-fees-heading" className="flex flex-col gap-3 rounded-2xl p-5 sm:p-6">
          <h2 className="text-base font-semibold" id="gym-fees-heading">Frais</h2>
          <p className="text-sm text-muted-foreground">Gérez la liste des frais de votre salle : inscription, carte et casier.</p>
          <ActionLink emphasis="secondary" href={`/dashboard/fees?organization=${organizationId}`}>Gérer les frais</ActionLink>
        </Card>
        {!readOnly ? (
          <Card aria-labelledby="room-setup-heading" className="flex flex-col gap-3 rounded-2xl p-5 sm:p-6">
            <div className="flex flex-col gap-1">
              <h2 className="text-base font-semibold" id="room-setup-heading">Configuration de la salle</h2>
              <p className="text-sm text-muted-foreground">
                Réaffichez la liste de démarrage sur le tableau de bord pour suivre les premières étapes de votre salle.
              </p>
            </div>
            <ReopenSetupChecklistButton organizationId={organizationId} />
          </Card>
        ) : null}
        <Card className="grid gap-2 rounded-2xl p-5"><h2 className="font-semibold">Départs des membres</h2><p className="text-sm text-muted-foreground">Consultez les motifs des départs confirmés.</p><ActionLink emphasis="secondary" href={`/dashboard/gym/departures?organization=${organizationId}`}>Voir les départs</ActionLink></Card>
        <GymExportCard key={`export-${organizationId}`} organizationId={organizationId} />
      </section>
    </WorkspaceShell>
  );
}

function GymUnavailable({ denied }: { denied: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen
        eyebrow={APP_EYEBROW}
        lang="fr-MA"
        lead={
          denied
            ? "Seul le propriétaire de la salle peut modifier ses informations et son logo."
            : "Les informations de votre salle n’ont pas pu être chargées. Réessayez."
        }
        title={denied ? "Accès refusé" : "Ma salle indisponible"}
        width="wide"
      >
        <div className="flex flex-wrap items-center gap-2">
          {denied ? null : <RetryLedger />}
          <ActionLink emphasis={denied ? "primary" : "secondary"} href="/dashboard">
            Retour au tableau de bord
          </ActionLink>
        </div>
      </AppScreen>
    </>
  );
}
