import { Pagination } from "@/components/pagination";
import { Badge } from "@/components/ui/badge";
import { Table } from "@/components/ui/table";
import { NativeSelect } from "@/components/ui/select";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { formatSiteDate } from "@/lib/format";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { pageRefusalMessage } from "../_lib/page-access";
import { LiveFilterForm } from "../_components/live-filter-form";
import { phoneRows } from "../_components/phone-rows";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { validUuid } from "../members/contracts";
import { ActionCells } from "./action-cells";
import { DeadlineExport } from "./deadline-export";
import { checkoutCapabilities } from "./checkout-capabilities";
import { CheckoutWorkspace } from "./checkout-workspace";
import { CodeButton, RowActions } from "./checkout-triggers";
import { ReminderButtons } from "./reminder-buttons";
import { canCollectCash, canReadCashReceipts, canRenewWithCollect, deadlineDateLabels, paymentLabels, PLAN_UNKNOWN_LABEL, views } from "./contracts";
import { DEADLINE_PAGE_SIZE, DEADLINES_PATH, deadlineExportHref, deadlineFilters, deadlinesHref, listDeadlines, type DeadlineSearch } from "./data";

export const dynamic = "force-dynamic";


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
  if (!validUuid(selectedId)) return <Unavailable denied />;
  if (filters.siteId && !validUuid(filters.siteId)) return <Unavailable />;
  const result = await listDeadlines(selectedId, filters, offset, DEADLINE_PAGE_SIZE, request);
  if (!result.ok) {
    if (result.failure === "unauthenticated") {
      redirect(result.code === "SESSION_INVALIDATED" ? SESSION_INVALIDATED_REAUTH_PATH : "/login");
    }
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(selectedId, request, result);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="deadlines" title="Accès refusé" lang="fr-MA" message={pageRefusalMessage("deadlines", refused.organization)} />;
      }
    }
    return <Unavailable denied={result.failure === "forbidden"} />;
  }
  const organization = result.organization;
  const organizationId = organization.id;

  const exportHref = deadlineExportHref(organizationId, filters);
  const canOperate = canCollectCash(organization) || canReadCashReceipts(organization) || canRenewWithCollect(organization);
  const reminderKind = filters.view === "expired" ? "expired" : filters.view === "overdue" ? "overdue" : "expiring";

  return (
    <WorkspaceShell organization={organization} workspace={result.workspace} trail={[{ label: "Échéances" }]}>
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
            <NativeSelect key={filters.view} id="deadline-view" name="view" data-default-filter-value="today" defaultValue={filters.view} className="h-11 w-full rounded-lg border border-border bg-background px-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
              {views.map(view => <option key={view.key} value={view.key}>{view.label}</option>)}
            </NativeSelect>
          </label>
          <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56" htmlFor="deadline-site">
            Site
            <NativeSelect key={filters.siteId ?? ""} id="deadline-site" name="siteId" defaultValue={filters.siteId ?? ""} className="h-11 w-full rounded-lg border border-border bg-background px-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
              <option value="">Tous les sites</option>
              {organization.sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
            </NativeSelect>
          </label>
        </LiveFilterForm>

      <DeadlineRows result={result} organizationId={organizationId} filters={filters} offset={offset} canOperate={canOperate} reminderKind={reminderKind} />
      </section>
      </CheckoutWorkspace>
    </WorkspaceShell>
  );
}

function Unavailable({ denied = false }: { denied?: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen lang="fr-MA" eyebrow="Gymtrack · Espace de travail" title={denied ? "Accès refusé" : "Échéances indisponibles"}
        lead={denied ? "Vérifiez que vous êtes propriétaire de cette organisation et que le site lui appartient." : "Vérifiez les filtres ou réessayez depuis le tableau de bord."}
        width="wide">
        <ActionLink emphasis="primary" href="/dashboard">Retour au tableau de bord</ActionLink>
      </AppScreen>
    </>
  );
}

function DeadlineRows({ result, organizationId, filters, offset, canOperate, reminderKind }: { result: Extract<Awaited<ReturnType<typeof listDeadlines>>, { ok: true }>; organizationId: string; filters: NonNullable<ReturnType<typeof deadlineFilters>>; offset: number; canOperate: boolean; reminderKind: "expired" | "overdue" | "expiring" }) {
    const { data } = result;
  const columns = ["Nom complet", "Matricule", "Site", "Formule", deadlineDateLabels[filters.view], "Règlement", "Rappel"];
  return <>
      {data.items.length ? (
        <Card className={phoneRows.frame}>
          <Table role="table" className={`${phoneRows.table} sm:min-w-[42rem]`}>
            <thead className={phoneRows.head}>
              <tr>{[...columns, ...(canOperate ? ["Actions"] : [])].map(column => <th key={column} scope="col" className="px-4 py-3 font-medium">{column}</th>)}</tr>
            </thead>
            <tbody role="rowgroup" className={phoneRows.body}>
              {data.items.map(item => (
                <tr key={item.periodId ?? item.membershipId} role="row" aria-label={`${item.name} ${item.memberNumber}`} className={phoneRows.row}>
                  <td role="cell" className={`${phoneRows.cell} font-medium`}>
                    <Link prefetch={false} className="text-primary underline-offset-4 hover:underline"
                      href={`/dashboard/memberships/${item.membershipId}?organization=${organizationId}`}
                    >{item.name}</Link>
                  </td>
                  <td role="cell" className={`${phoneRows.cell} whitespace-nowrap`}>{item.memberNumber}</td>
                  <td role="cell" className={`${phoneRows.cell} ${phoneRows.wide}`}>{item.site}</td>
                  <td role="cell" className={`${phoneRows.cell} ${phoneRows.wide}`}>{item.plan ?? PLAN_UNKNOWN_LABEL}</td>
                  <td role="cell" className={`${phoneRows.cell} sm:whitespace-nowrap`}>
                    <span className={phoneRows.label}>{deadlineDateLabels[filters.view]} </span>
                    <time dateTime={item.date}>{formatSiteDate(item.date)}</time>
                  </td>
                  <td role="cell" className={`${phoneRows.cell} whitespace-nowrap`}>
                    {item.paymentState === "paid"
                      ? <Badge className="border-success-border bg-success px-2.5 py-1 font-semibold text-success-foreground">Payé</Badge>
                      : paymentLabels[item.paymentState]}
                  </td>
                  <ActionCells
                    reminder={<td role="cell" className={`${phoneRows.cell} ${phoneRows.actions} max-sm:order-last`}>
                      <ReminderButtons date={item.date} kind={reminderKind} name={item.name} phone={item.phone} />
                    </td>}
                    actions={canOperate ? <td role="cell" className={`${phoneRows.cell} ${phoneRows.actions}`}><RowActions row={item} /></td> : null}
                  />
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
