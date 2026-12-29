import { redirect } from "next/navigation";
import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { ReadOnlyNotice } from "../_components/record-ui";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedOrganization } from "../_lib/selected-organization";
import { pageRefusalMessage, canOpenWorkspacePage } from "../_lib/page-access";
import {
  CLOSURES_PATH,
  CLOSURE_PAGE_SIZE,
  closureListResponse,
} from "./contracts";
import { ClosuresWorkspace } from "./closures-workspace";

export const dynamic = "force-dynamic";

const MAX_OFFSET = 100000;

export default async function ClosuresPage({ searchParams }: {
  searchParams: Promise<{ organization?: string | string[]; offset?: string | string[] }>;
}) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, CLOSURES_PATH, request);
  if ("failure" in selection) {
    if (selection.failure === "unauthenticated") redirect("/login");
    return <ClosuresUnavailable />;
  }
  if (typeof selection.organizationId !== "string") return <ClosuresUnavailable />;
  const rawOffset = params.offset;
  const offset = typeof rawOffset === "string" && /^\d+$/.test(rawOffset) ? Number(rawOffset) : rawOffset === undefined ? 0 : -1;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > MAX_OFFSET) return <ClosuresUnavailable />;

  const requestedId = selection.organizationId.toLowerCase();
  const result = await request({
    path: `/closures?limit=${CLOSURE_PAGE_SIZE}&offset=${offset}`,
    organizationId: requestedId,
    validateResponse: closureListResponse,
    authorizeOrganization: organization => canOpenWorkspacePage(organization, "closures"),
  });
  if (!result.ok) {
    if (result.failure === "unauthenticated") {
      redirect(result.code === "SESSION_INVALIDATED" ? SESSION_INVALIDATED_REAUTH_PATH : "/login");
    }
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(requestedId, request, result);
      if (refused) {
        return (
          <WorkspaceRefusal
            organization={refused.organization}
            workspace={refused.workspace}
            page="closures"
            title="Accès refusé"
            message={pageRefusalMessage("closures", refused.organization)}
          />
        );
      }
    }
    return <ClosuresUnavailable denied={result.failure === "forbidden"} />;
  }
  const organization = result.organization;
  const organizationId = organization.id;
  const readOnly = organization.status !== "active";
  const href = (start: number) => `${CLOSURES_PATH}?organization=${encodeURIComponent(organizationId)}&offset=${start}`;

  return (
    <WorkspaceShell organization={organization} workspace={result.workspace}>
      <section lang="fr-MA" aria-labelledby="closures-heading" className="flex flex-col gap-5">
        <PageHeader
          headingId="closures-heading"
          title="Fermetures"
          description="Annoncez une fermeture de site, vérifiez les abonnements concernés, puis rendez les jours perdus. Les paiements et les reçus ne changent pas."
        />
        {readOnly ? <ReadOnlyNotice>Cette salle est en lecture seule : aucune fermeture ne peut être créée, étendue ou annulée.</ReadOnlyNotice> : null}
        <ClosuresWorkspace
          key={organizationId}
          organizationId={organizationId}
          sites={organization.sites.map(({ id, name }) => ({ id, name }))}
          initialPage={result.data}
          readOnly={readOnly}
        />
        {offset > 0 || result.data.hasMore ? (
          <Pagination
            appearance="operational"
            label="Pages des fermetures"
            previous={offset > 0 ? href(Math.max(0, offset - CLOSURE_PAGE_SIZE)) : null}
            next={result.data.hasMore && offset + CLOSURE_PAGE_SIZE <= MAX_OFFSET ? href(offset + CLOSURE_PAGE_SIZE) : null}
          />
        ) : null}
      </section>
    </WorkspaceShell>
  );
}

function ClosuresUnavailable({ denied = false }: { denied?: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen
        lang="fr-MA"
        eyebrow={APP_EYEBROW}
        title={denied ? "Accès refusé" : "Fermetures indisponibles"}
        lead={denied ? "Votre rôle ne donne pas accès aux fermetures de cette salle." : "Les fermetures n’ont pas pu être chargées. Réessayez depuis votre tableau de bord."}
        width="wide"
      >
        <ActionLink emphasis="primary" href="/dashboard">Retour au tableau de bord</ActionLink>
      </AppScreen>
    </>
  );
}
