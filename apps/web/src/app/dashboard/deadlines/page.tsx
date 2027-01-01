import { AnswerSummary, MemberAnswerDialog } from "../_components/member-answer/answer-dialog";
import { canEditMemberSite } from "../members/contracts";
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
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatMad, formatSiteDate } from "@/lib/format";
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
import { rowReminderKind } from "./reminder";
import { ReminderButtons } from "./reminder-buttons";
import { deadlineRowKey } from "./reminder-rows";
import { ReminderSelection, SelectDeadline } from "./reminder-selection";
import { canCollectCash, canReadCashReceipts, canRenewWithoutCollect, canSettleMembershipWithoutCollect, canViewOverduePayments, deadlineDateLabels, deadlinePaymentLabel, deadlineRowDateLabel, dueDayLabel, dueDayTone, lateRanges, paymentTones, PLAN_UNKNOWN_LABEL, renewalEnds, views, type Deadline, type DeadlineTotal, type DeadlineView } from "./contracts";
import { DEADLINE_PAGE_SIZE, DEADLINES_PATH, deadlineExportHref, deadlineFilters, deadlinesHref, listDeadlines, type DeadlineFilters, type DeadlineSearch } from "./data";

export const dynamic = "force-dynamic";

const selectClass = "h-11 w-full rounded-lg border border-border bg-background px-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

type PeriodFilter = { name: string; label: string; all: string; options: readonly { key: string; label: string }[] };

const periodFilters: Record<DeadlineView, PeriodFilter> = {
  unpaid: { name: "late", label: "Retard", all: "Tous les paiements", options: lateRanges },
  renewal: { name: "ends", label: "Fin d’abonnement", all: "Toutes les dates", options: renewalEnds },
};

const emptyLists = {
  unpaid: { title: "Rien à encaisser", description: "Aucun paiement enregistré comme non payé ne correspond à ces filtres." },
  renewal: { title: "Aucun abonnement à renouveler", description: "Aucun abonnement qui se termine bientôt ou qui est terminé ne correspond à ces filtres." },
} as const satisfies Record<DeadlineView, object>;

const emptyLaterPage = { title: "Aucune ligne sur cette page", description: "Revenez à la page précédente pour voir la liste." } as const;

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
  const shownViews = views.filter(({ key }) => key !== "unpaid" || canViewOverduePayments(organization));
  const periodFilter = periodFilters[filters.view];
  const period = filters.late ?? filters.ends ?? "";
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

        <nav aria-label="Listes des échéances" className="flex flex-wrap gap-2">
          {shownViews.map(({ key, label }) => (
            <Button asChild key={key} size="operational" variant={key === filters.view ? "default" : "outline"}>
              <Link aria-current={key === filters.view ? "page" : undefined} href={deadlinesHref(organizationId, { view: key, siteId: filters.siteId })} prefetch={false}>
                {label}
              </Link>
            </Button>
          ))}
        </nav>

        <LiveFilterForm className={filterBarClass}>
          <input type="hidden" name="organization" value={organizationId} />
          <input type="hidden" name="view" value={filters.view} />
          <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56" htmlFor="deadline-period">
            {periodFilter.label}
            <NativeSelect key={`${filters.view}:${period}`} id="deadline-period" name={periodFilter.name} data-default-filter-value={period} defaultValue={period} className={selectClass}>
              <option value="">{periodFilter.all}</option>
              {periodFilter.options.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
            </NativeSelect>
          </label>
          <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56" htmlFor="deadline-site">
            Site
            <NativeSelect key={filters.siteId ?? ""} id="deadline-site" name="siteId" defaultValue={filters.siteId ?? ""} className={selectClass}>
              <option value="">Tous les sites</option>
              {organization.sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
            </NativeSelect>
          </label>
        </LiveFilterForm>

      {result.data.total ? <UnpaidTotal total={result.data.total} /> : null}

      <ReminderSelection key={`${filters.view}:${period}:${filters.siteId ?? ""}`} filters={filters} offset={offset} rows={result.data.items}>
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

function UnpaidTotal({ total }: { total: DeadlineTotal }) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-2xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground tabular-nums">
      Total à encaisser
      <strong className="text-lg font-semibold text-foreground">{formatMad(total.amountMinor)}</strong>
      <span>{`${total.count} ${total.count === 1 ? "paiement" : "paiements"}`}</span>
    </p>
  );
}

function PaymentCell({ item, view }: { item: Deadline; view: DeadlineView }) {
  if (view !== "unpaid" || item.amountMinor === null) {
    return <StatusPill label={deadlinePaymentLabel(item)} tone={paymentTones[item.paymentState]} />;
  }
  return (
    <span className="flex flex-col items-start gap-1 max-sm:items-end">
      <span className="font-semibold text-foreground tabular-nums">{formatMad(item.amountMinor)}</span>
      {item.daysPast === undefined ? null : <StatusPill label={dueDayLabel(item.daysPast)} tone={dueDayTone(item.daysPast)} />}
    </span>
  );
}

function DeadlineRows({ result, organizationId, filters, offset, canOperate }: { result: Extract<Awaited<ReturnType<typeof listDeadlines>>, { ok: true }>; organizationId: string; filters: DeadlineFilters; offset: number; canOperate: boolean }) {
    const { data } = result;
  const columns = ["Membre", "Formule et site", deadlineDateLabels[filters.view], filters.view === "unpaid" ? "Montant" : "Règlement", "Rappel"];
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
                    {(filters.view === "unpaid" || filters.view === "renewal") ? <><AnswerSummary answer={item.lastAnswer}/><MemberAnswerDialog organizationId={organizationId} memberId={item.memberId} canRecord={canEditMemberSite(result.organization,item.siteId)} /></> : null}
                    {filters.view === "unpaid" && item.phone ? <span className="block whitespace-nowrap text-muted-foreground tabular-nums">{item.phone}</span> : null}
                  </td>
                  <td className={`${phoneRows.cell} ${phoneRows.wide}`}>
                    <span className="block">{item.plan ?? PLAN_UNKNOWN_LABEL}</span>
                    <span className="block text-muted-foreground">{item.site}</span>
                  </td>
                  <td className={`${phoneRows.cell} ${phoneRows.wide} tabular-nums sm:whitespace-nowrap`}>
                    <span className={filters.view === "unpaid" ? phoneRows.label : "text-muted-foreground"}>{deadlineRowDateLabel(filters.view, item)} </span>
                    <time dateTime={item.date}>{formatSiteDate(item.date)}</time>
                  </td>
                  <td className={`${phoneRows.cell} whitespace-nowrap max-sm:-order-1`}>
                    <PaymentCell item={item} view={filters.view} />
                  </td>
                  <ActionCells
                    reminder={<td className={`${phoneRows.cell} ${phoneRows.actions} max-sm:order-last`}>
                      <ReminderButtons compact kind={rowReminderKind(filters.view, item)} row={item} />
                    </td>}
                    actions={canOperate ? <td className={`${phoneRows.cell} ${phoneRows.actions} ${phoneRows.pinned}`}><RowActions row={item} /></td> : null}
                  />
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : <EmptyState {...(offset > 0 ? emptyLaterPage : emptyLists[filters.view])} />}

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
