import { Pagination } from "@/components/pagination";
import { Badge } from "@/components/ui/badge";
import { Table } from "@/components/ui/table";
import { NativeSelect } from "@/components/ui/select";
import { Suspense } from "react";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { formatSiteDate } from "@/lib/format";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { LiveFilterForm } from "../_components/live-filter-form";
import { ListRowsSkeleton } from "../_components/loading-skeletons";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { validUuid } from "../members/contracts";
import { DeadlineExport } from "./deadline-export";
import { checkoutCapabilities } from "./checkout-capabilities";
import { CheckoutWorkspace } from "./checkout-workspace";
import { CodeButton, RowActions } from "./checkout-triggers";
import { ReminderButtons } from "./reminder-buttons";
import { canCollectCash, canReadCashReceipts, canRenewWithCollect, canViewDeadlines, paymentLabels, PLAN_UNKNOWN_LABEL, views } from "./contracts";
import { DEADLINE_PAGE_SIZE, DEADLINES_PATH, deadlineExportHref, deadlineFilters, deadlinesHref, listDeadlines, type DeadlineSearch } from "./data";

export const dynamic = "force-dynamic";

const columns = ["Nom complet", "Matricule", "Site", "Formule", "Échéance", "Règlement", "Rappel"];

export default async function DeadlinesPage({ searchParams }: { searchParams: Promise<DeadlineSearch> }) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, DEADLINES_PATH, request);
  const filters = deadlineFilters(params);
  const rawOffset = params.offset ?? "0";
  const offset = typeof rawOffset === "string" && /^\d+$/.test(rawOffset) ? Number(rawOffset) : -1;
  if ("failure" in selection || typeof selection.organizationId !== "string" || !filters ||
    !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) return <Unavailable />;

  const selectedId = selection.organizationId.toLowerCase();
  const list = validUuid(selectedId) && (!filters.siteId || validUuid(filters.siteId))
    ? listDeadlines(selectedId, filters, offset, DEADLINE_PAGE_SIZE, request)
    : null;
  const context = await request.getContext();
  if (!context.ok) {
    if (context.reason === "unauthenticated") redirect("/login");
    return <Unavailable denied={context.reason === "forbidden"} />;
  }
  const organization = context.context.organizations.find(item => item.id.toLowerCase() === selectedId);
  if (!organization || !canViewDeadlines(organization)) return <Unavailable denied />;
  const organizationId = organization.id;

  const deadlineList = list ?? listDeadlines(organizationId, filters, offset, DEADLINE_PAGE_SIZE, request);
  const exportHref = deadlineExportHref(organizationId, filters);
  const canOperate = canCollectCash(organization) || canReadCashReceipts(organization) || canRenewWithCollect(organization);
  const reminderKind = filters.view === "expired" ? "expired" : filters.view === "overdue" ? "overdue" : "expiring";

  return (
    <WorkspaceShell organization={organization} trail={[{ label: "Échéances" }]}>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization)} key={organizationId}>
      <section lang="fr-MA" aria-labelledby="deadlines-heading" className="flex flex-col gap-5">
        <PageHeader
          actions={<div className="flex flex-wrap gap-2">{canCollectCash(organization) && <CodeButton />}
            {organization.role === "owner" && <DeadlineExport key={exportHref} href={exportHref} />}</div>}
          headingId="deadlines-heading"
          title="Échéances"
        />

        <LiveFilterForm className="flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-card p-4 sm:p-5">
          <input type="hidden" name="organization" value={organizationId} />
          <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56" htmlFor="deadline-view">
            Afficher
            <NativeSelect id="deadline-view" name="view" data-default-filter-value="today" defaultValue={filters.view} className="h-11 w-full rounded-lg border border-border bg-background px-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
              {views.map(view => <option key={view.key} value={view.key}>{view.label}</option>)}
            </NativeSelect>
          </label>
          <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56" htmlFor="deadline-site">
            Site
            <NativeSelect id="deadline-site" name="siteId" defaultValue={filters.siteId ?? ""} className="h-11 w-full rounded-lg border border-border bg-background px-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
              <option value="">Tous les sites</option>
              {organization.sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
            </NativeSelect>
          </label>
        </LiveFilterForm>

      <Suspense fallback={<ListRowsSkeleton label="Chargement des échéances" table />}>
        <DeadlineRows list={deadlineList} organizationId={organizationId} filters={filters} offset={offset} canOperate={canOperate} reminderKind={reminderKind} />
      </Suspense>
      </section>
      </CheckoutWorkspace>
    </WorkspaceShell>
  );
}

function Unavailable({ embedded = false, denied = false }: { embedded?: boolean; denied?: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen lang="fr-MA" embedded={embedded} eyebrow="Gymtrack · Espace de travail" title={denied ? "Accès refusé" : "Échéances indisponibles"}
        lead={denied ? "Vérifiez que vous êtes propriétaire de cette organisation et que le site lui appartient." : "Vérifiez les filtres ou réessayez depuis le tableau de bord."}
        width="wide">
        <ActionLink emphasis="primary" href="/dashboard">Retour au tableau de bord</ActionLink>
      </AppScreen>
    </>
  );
}

async function DeadlineRows({ list, organizationId, filters, offset, canOperate, reminderKind }: { list: ReturnType<typeof listDeadlines>; organizationId: string; filters: NonNullable<ReturnType<typeof deadlineFilters>>; offset: number; canOperate: boolean; reminderKind: "expired" | "overdue" | "expiring" }) {
    const result = await list;
    if (!result.ok) {
      if (result.failure === "unauthenticated") redirect("/login");
      return <Unavailable embedded denied={result.failure === "forbidden"} />;
    }
    const { data } = result;
  return <>
      {data.items.length ? (
        <Card className="gap-0 overflow-x-auto rounded-2xl p-0">
          <Table className="w-full min-w-[42rem] text-left text-sm">
            <thead className="border-b border-border bg-muted/50 text-muted-foreground">
              <tr>{[...columns, ...(canOperate ? ["Actions"] : [])].map(column => <th key={column} scope="col" className="px-4 py-3 font-medium">{column}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.items.map(item => (
                <tr key={item.periodId ?? item.membershipId}>
                  <td className="px-4 py-3 font-medium">
                    <Link prefetch={false} className="text-primary underline-offset-4 hover:underline"
                      href={`/dashboard/memberships/${item.membershipId}?organization=${organizationId}`}
                    >{item.name}</Link>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">{item.memberNumber}</td>
                  <td className="px-4 py-3">{item.site}</td>
                  <td className="px-4 py-3">{item.plan ?? PLAN_UNKNOWN_LABEL}</td>
                  <td className="whitespace-nowrap px-4 py-3"><time dateTime={item.date}>{formatSiteDate(item.date)}</time></td>
                  <td className="whitespace-nowrap px-4 py-3">
                    {item.paymentState === "paid"
                      ? <Badge className="border-success-border bg-success px-2.5 py-1 font-semibold text-success-foreground">Payé</Badge>
                      : paymentLabels[item.paymentState]}
                  </td>
                  <td className="px-4 py-3">
                    <ReminderButtons date={item.date} kind={reminderKind} name={item.name} phone={item.phone} />
                  </td>
                  {canOperate && <td className="px-4 py-3"><RowActions row={item} /></td>}
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : <EmptyState title="Aucune échéance" description="Aucun résultat ne correspond aux filtres sélectionnés." />}

      {offset || data.hasMore ? (
        <Pagination
          appearance="operational"
          label="Pages des échéances"
          previous={offset > 0 ? deadlinesHref(organizationId, filters, Math.max(0, offset - DEADLINE_PAGE_SIZE)) : null}
          next={data.hasMore && offset < 100000 ? deadlinesHref(organizationId, filters, Math.min(100000, offset + DEADLINE_PAGE_SIZE)) : null}
        />
      ) : null}
  </>;
}
