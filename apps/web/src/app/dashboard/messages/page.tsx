import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { PageHeader } from "@/components/page-header";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { parseSavedTexts } from "../_components/member-message/saved-texts";
import { ReadOnlyNotice } from "../_components/record-ui";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedOwnerRead } from "../_lib/selected-organization";
import { RetryLedger } from "../payments/ledger-retry";
import { restoreMessageTextAction, saveMessageTextAction } from "./actions";
import { MESSAGES_PATH } from "./contracts";
import { MessagesEditor } from "./messages-editor";

export const dynamic = "force-dynamic";

export default async function MessagesPage({ searchParams }: {
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const { organization: requested } = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOwnerRead(requested, MESSAGES_PATH, request, (organizationId) => request({
    path: "/message-texts?include=closure",
    organizationId,
    validateResponse: parseSavedTexts,
    authorizeOrganization: (organization) => organization.role === "owner",
  }));
  if ("failure" in selection) {
    const denied = selection.failure === "forbidden";
    if (denied && typeof requested === "string") {
      const refused = await resolveRefusedWorkspace(requested, request, selection);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="messages" title="Messages WhatsApp indisponibles" />;
      }
    }
    return <MessagesUnavailable denied={denied} />;
  }

  const { organization, organizationId, result } = selection;
  const readOnly = organization.status !== "active";
  return (
    <WorkspaceShell organization={organization} workspace={result.workspace}>
      <section lang="fr-MA" aria-labelledby="messages-heading" className="flex flex-col gap-5">
        <PageHeader
          description="Écrivez les messages de votre salle. Votre équipe les relit et les envoie elle-même dans WhatsApp."
          headingId="messages-heading"
          title="Messages WhatsApp"
        />
        {readOnly ? <ReadOnlyNotice>Cette salle est en lecture seule.</ReadOnlyNotice> : null}
        <MessagesEditor
          key={organizationId}
          organizationId={organizationId}
          organizationName={organization.name}
          readOnly={readOnly}
          received={result.data}
          restoreAction={restoreMessageTextAction}
          saveAction={saveMessageTextAction}
        />
      </section>
    </WorkspaceShell>
  );
}

function MessagesUnavailable({ denied }: { denied: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen
        lang="fr-MA"
        eyebrow={APP_EYEBROW}
        title={denied ? "Accès refusé" : "Messages WhatsApp indisponibles"}
        lead={denied ? "Seul le propriétaire de la salle peut modifier ces messages." : "Les textes de votre salle n’ont pas pu être chargés. Réessayez."}
        width="wide"
      >
        <div className="flex flex-wrap items-center gap-2">
          {denied ? null : <RetryLedger />}
          <ActionLink emphasis={denied ? "primary" : "secondary"} href="/dashboard">Retour au tableau de bord</ActionLink>
        </div>
      </AppScreen>
    </>
  );
}
