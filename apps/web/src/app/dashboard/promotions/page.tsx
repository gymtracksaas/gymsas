import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { ReadOnlyNotice } from "../_components/record-ui";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedOwnerRead } from "../_lib/selected-organization";
import { RetryLedger } from "../payments/ledger-retry";
import { changeOfferAction, saveOfferAction } from "./actions";
import { MAX_OFFER_OFFSET, OFFER_PAGE_SIZE, PROMOTIONS_PATH, offerPageResponse } from "./contracts";
import { PromotionsWorkspace } from "./promotions-workspace";

export const dynamic = "force-dynamic";

function pageOffset(value: string | string[] | undefined): number {
  const offset = typeof value === "string" && /^\d{1,6}$/.test(value) ? Number(value) : 0;
  return offset <= MAX_OFFER_OFFSET ? offset : 0;
}

export default async function PromotionsPage({ searchParams }: {
  searchParams: Promise<{ organization?: string | string[]; offset?: string | string[] }>;
}) {
  const { organization: requested, offset: requestedOffset } = await searchParams;
  const offset = pageOffset(requestedOffset);
  const request = createCustomerApiRequester();
  const selection = await selectedOwnerRead(requested, PROMOTIONS_PATH, request, (organizationId) => request({
    path: `/offers?limit=${OFFER_PAGE_SIZE}&offset=${offset}`,
    organizationId,
    validateResponse: offerPageResponse(offset),
    authorizeOrganization: (organization) => organization.role === "owner",
  }));
  if ("failure" in selection) {
    const denied = selection.failure === "forbidden";
    if (denied && typeof requested === "string") {
      const refused = await resolveRefusedWorkspace(requested, request, selection);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="promotions" title="Promotions indisponibles" />;
      }
    }
    return <PromotionsUnavailable denied={denied} />;
  }

  const { organization, organizationId, result } = selection;
  const { items, hasMore } = result.data;
  const readOnly = organization.status !== "active";
  const href = (start: number) => `${PROMOTIONS_PATH}?organization=${encodeURIComponent(organizationId)}&offset=${start}`;
  return (
    <WorkspaceShell organization={organization} workspace={result.workspace}>
      <section lang="fr-MA" aria-labelledby="promotions-heading" className="flex flex-col gap-5">
        <PageHeader
          description="Préparez une offre avec un prix plus bas pour certaines formules. Le prix normal de vos formules ne change pas."
          headingId="promotions-heading"
          title="Promotions"
        />
        {readOnly ? <ReadOnlyNotice>Cette salle est en lecture seule.</ReadOnlyNotice> : null}
        <PromotionsWorkspace
          changeAction={changeOfferAction}
          firstPage={offset === 0}
          key={organizationId}
          offers={items}
          organizationId={organizationId}
          readOnly={readOnly}
          saveAction={saveOfferAction}
        />
        {offset > 0 || hasMore ? (
          <Pagination
            appearance="operational"
            label="Pages des promotions"
            next={hasMore && offset + OFFER_PAGE_SIZE <= MAX_OFFER_OFFSET ? href(offset + OFFER_PAGE_SIZE) : null}
            previous={offset > 0 ? href(Math.max(0, offset - OFFER_PAGE_SIZE)) : null}
          />
        ) : null}
      </section>
    </WorkspaceShell>
  );
}

function PromotionsUnavailable({ denied }: { denied: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen
        lang="fr-MA"
        eyebrow={APP_EYEBROW}
        title={denied ? "Accès refusé" : "Promotions indisponibles"}
        lead={denied ? "Seul le propriétaire de la salle peut gérer les promotions." : "Les promotions de votre salle n’ont pas pu être chargées. Réessayez."}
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
