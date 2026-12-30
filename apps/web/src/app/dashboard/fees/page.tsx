import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { WorkspaceShell } from "../_components/workspace-shell";
import { ReadOnlyNotice } from "../_components/record-ui";
import { selectedOwnerRead } from "../_lib/selected-organization";
import { FEE_PAGE_SIZE, FEE_PATH, feePageResponse } from "./contracts";
import { FeeForm } from "./fee-form";

export const dynamic = "force-dynamic";

export default async function FeesPage({ searchParams }: {
  searchParams: Promise<{ organization?: string | string[]; offset?: string | string[] }>;
}) {
  const { organization: requested, offset: rawOffset } = await searchParams;
  const offset = typeof rawOffset === "string" && /^\d{1,6}$/.test(rawOffset) && Number(rawOffset) <= 100000 ? Number(rawOffset) : 0;
  const request = createCustomerApiRequester();
  const result = await selectedOwnerRead(requested, FEE_PATH, request, org => request({
    path: `/fees?limit=${FEE_PAGE_SIZE}&offset=${offset}`, organizationId: org,
    validateResponse: feePageResponse(org, offset), authorizeOrganization: organization => organization.role === "owner",
  }));
  if ("failure" in result) {
    return <><WorkspaceScopeClear /><AppScreen eyebrow={APP_EYEBROW} lang="fr-MA" title={result.failure === "forbidden" ? "Accès refusé" : "Frais indisponibles"}
      lead={result.failure === "forbidden" ? "Seul le propriétaire de la salle peut gérer les frais." : "La liste des frais n’a pas pu être chargée. Réessayez."}>
      {typeof requested === "string" ? <ActionLink emphasis="secondary" href={`${FEE_PATH}?organization=${encodeURIComponent(requested)}`}>Réessayer</ActionLink> : null}
    </AppScreen></>;
  }
  const { organizationId, organization } = result;
  const readOnly = organization.status !== "active";
  const { items, hasMore } = result.result.data;
  const href = (next: number) => `${FEE_PATH}?organization=${organizationId}&offset=${next}`;
  return <WorkspaceShell organization={organization} workspace={result.result.workspace}>
    <section lang="fr-MA" className="space-y-4" aria-labelledby="fees-heading">
      <PageHeader title="Frais" headingId="fees-heading" description="Définissez les frais autorisés dans les sites de cette salle. Maximum : 20 frais actifs."
        back={{ href: `/dashboard/gym?organization=${organizationId}`, label: "Ma salle" }} />
      {readOnly ? <ReadOnlyNotice>Cette salle est en lecture seule.</ReadOnlyNotice> : offset === 0 ? <FeeForm organizationId={organizationId} readOnly={false} /> : null}
      {items.length === 0 ? <p role="status" className="rounded-xl border p-4 text-sm text-muted-foreground">Aucun frais enregistré.</p> :
        <div className="grid gap-3 lg:grid-cols-2">{items.map(fee => <FeeForm key={`${fee.id}:${fee.name}:${fee.priceMinor}:${fee.active}:${fee.required}:${fee.repeatable}`} initial={fee} organizationId={organizationId} readOnly={readOnly} />)}</div>}
      {offset > 0 || hasMore ? <Pagination label="Pages des frais" previous={offset > 0 ? href(Math.max(0, offset - FEE_PAGE_SIZE)) : null}
        next={hasMore && offset + FEE_PAGE_SIZE <= 100000 ? href(offset + FEE_PAGE_SIZE) : null} /> : null}
    </section>
  </WorkspaceShell>;
}
