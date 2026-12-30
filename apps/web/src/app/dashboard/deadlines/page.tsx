import { Pagination } from "@/components/pagination";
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
import { StatusPill } from "@/components/status";
import { Card } from "@/components/ui/card";
import { formatSiteDate } from "@/lib/format";
import { memberReference } from "@/lib/member-code";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { pageRefusalMessage } from "../_lib/page-access";
import { LiveFilterForm } from "../_components/live-filter-form";
import { phoneRows } from "../_components/phone-rows";
import { filterBarClass } from "../_components/record-ui";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { validUuid } from "../members/contracts";
import { ActionCells } from "./action-cells";
import { DeadlineExport } from "./deadline-export";
import { checkoutCapabilities } from "./checkout-capabilities";
import { CheckoutWorkspace } from "./checkout-workspace";
import { CodeButton, RowActions } from "./checkout-triggers";
import { viewReminderKind } from "./reminder";
import { ReminderButtons } from "./reminder-buttons";
import { deadlineRowKey } from "./reminder-rows";
import { ReminderSelection, SelectDeadline } from "./reminder-selection";
import { canCollectCash, canReadCashReceipts, canRenewWithoutCollect, canSettleMembershipWithoutCollect, deadlineDateLabels, deadlinePaymentLabel, paymentTones, PLAN_UNKNOWN_LABEL, views } from "./contracts";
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
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="deadlines" title="Accès refusé" message={pageRefusalMessage("deadlines", refused.organization)} />;
      }
    }
    return <Unavailable denied={result.failure === "forbidden"} />;
  }
  const organization = result.organization;
  const organizationId = organization.id;

  const exportHref = deadlineExportHref(organizationId, filters);
  const canOperate = canCollectCash(organization) || canReadCashReceipts(organization) ||
    canRenewWithoutCollect(organization) || canSettleMembershipWithoutCollect(organization);

  return (
    <WorkspaceShell organization={organization} workspace={result.workspace}>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization)} key={organizationId}>
      <section lang="fr-MA" aria-labelledby="deadlines-heading" className="flex flex-col gap-5">
        <PageHeader
          actions={<div className="flex flex-wrap gap-2">{canCollectCash(organization) && <CodeButton />}
            {organization.role === "owner" && <DeadlineExport key={exportHref} href={exportHref} />}</div>}
          headingId="deadlines-heading"
          title="Échéances"
        />

        <LiveFilterForm className={filterBarClass}>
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

      <ReminderSelection key={`${filters.view}:${filters.siteId ?? ""}`} offset={offset} rows={result.data.items} siteId={filters.siteId ?? null} view={filters.view}>
        <DeadlineRows result={result} organizationId={organizationId} filters={filters} offset={offset} canOperate={canOperate} />
      </ReminderSelection>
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
        lead={denied ? "Vérifiez que vous êtes propriétaire de cette salle et que le site lui appartient." : "Vérifiez les filtres ou réessayez depuis le tableau de bord."}
        width="wide">
        <ActionLink emphasis="primary" href="/dashboard">Retour au tableau de bord</ActionLink>
      </AppScreen>
    </>
  );
}

function DeadlineRows({ result, organizationId, filters, offset, canOperate }: { result: Extract<Awaited<ReturnType<typeof listDeadlines>>, { ok: true }>; organizationId: string; filters: NonNullable<ReturnType<typeof deadlineFilters>>; offset: number; canOperate: boolean }) {
    const { data } = result;
  const reminderKind = viewReminderKind(filters.view);
  const columns = ["Membre", "Formule et site", deadlineDateLabels[filters.view], "Règlement", "Rappel"];
  return <>
      {data.items.length ? (
        <Card className={phoneRows.frame}>
          <Table className={`${phoneRows.table} sm:min-w-[42rem]`}>
            <thead className={phoneRows.head}>
              <tr><th aria-label="Sélection" scope="col" className="w-12 py-3 pl-4" />{[...columns, ...(canOperate ? ["Actions"] : [])].map(column => <th key={column} scope="col" className={`px-4 py-3 font-medium ${column === "Actions" ? phoneRows.pinnedHead : ""}`}>{column}</th>)}</tr>
            </thead>
            <tbody className={phoneRows.body}>
              {data.items.map(item => (
                <tr key={deadlineRowKey(item)} aria-label={`${item.name} ${memberReference(item)}`} className={phoneRows.row}>
                  <td className={`${phoneRows.wide} max-sm:-order-3 sm:py-1 sm:pl-4`}>
                    <SelectDeadline label={`${item.name} ${memberReference(item)}`} rowKey={deadlineRowKey(item)} />
                  </td>
                  <td className={`${phoneRows.cell} max-sm:-order-2`}>
                    <Link prefetch={false} className="font-medium text-foreground underline-offset-4 hover:underline"
                      href={`/dashboard/memberships/${item.membershipId}?organization=${organizationId}`}
                    >{item.name}</Link>
                    <span className="block whitespace-nowrap text-muted-foreground tabular-nums">{memberReference(item)}</span>
                  </td>
                  <td className={`${phoneRows.cell} ${phoneRows.wide}`}>
                    <span className="block">{item.plan ?? PLAN_UNKNOWN_LABEL}</span>
                    <span className="block text-muted-foreground">{item.site}</span>
                  </td>
                  <td className={`${phoneRows.cell} ${phoneRows.wide} tabular-nums sm:whitespace-nowrap`}>
                    <span className={phoneRows.label}>{deadlineDateLabels[filters.view]} </span>
                    <time dateTime={item.date}>{formatSiteDate(item.date)}</time>
                  </td>
                  <td className={`${phoneRows.cell} whitespace-nowrap max-sm:-order-1`}>
                    <StatusPill label={deadlinePaymentLabel(item)} tone={paymentTones[item.paymentState]} />
                  </td>
                  <ActionCells
                    reminder={<td className={`${phoneRows.cell} ${phoneRows.actions} max-sm:order-last`}>
                      <ReminderButtons compact kind={reminderKind} row={item} />
                    </td>}
                    actions={canOperate ? <td className={`${phoneRows.cell} ${phoneRows.actions} ${phoneRows.pinned}`}><RowActions row={item} /></td> : null}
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
