import { FeeTotals } from "./fee-totals";
import { feesTotal } from "../_lib/fee-confirmation";
import { Button } from "@/components/ui/button";
import { LedgerShortcuts } from "./ledger-shortcuts";
import { Pagination } from "@/components/pagination";
import { Table } from "@/components/ui/table";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import { NativeSelect } from "@/components/ui/select";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatusPill } from "@/components/status";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { canReverseCash } from "../deadlines/contracts";
import { checkoutCapabilities } from "../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../deadlines/checkout-workspace";
import { formatMad, formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { LiveFilterForm } from "../_components/live-filter-form";
import { hasAppliedFilter } from "../_lib/applied-filters";
import { ListRowsSkeleton } from "../_components/loading-skeletons";
import { phoneRows } from "../_components/phone-rows";
import { Skeleton } from "@/components/ui/skeleton";
import { filterBarClass } from "../_components/record-ui";
import { WorkspaceShell } from "../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { selectedOrganization, selectedOwnerContext } from "@/app/dashboard/_lib/selected-organization";
import { ledgerDateInputType, ledgerDateIssue, ledgerFilters, ledgerFiltersWithoutDates, ledgerHref, type LedgerDateIssue, type LedgerFilters, type LedgerPayment, type LedgerSearchParams } from "./contracts";
import { LEDGER_PAGE_SIZE, openPaymentLedger, PAYMENTS_PATH, resolveLedgerCollector, type LedgerRowsResult } from "./data";
import { LedgerCollectorCombobox } from "./collector-combobox";
import { ledgerPeriod } from "./ledger-date-period";
import { RetryLedger } from "./ledger-retry";
import { CorrectionButton } from "./correction-button";
import { cashStillDue, correctionLinkTexts } from "./correction-contract";

export const dynamic = "force-dynamic";

const columns = ["Reçu le", "Montant", "Membre", "Site", "Encaissé par", "État"];

interface PageParams {
  searchParams: Promise<LedgerSearchParams>;
}

export default async function PaymentsPage({ searchParams }: PageParams) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const dateIssue = ledgerDateIssue(params);
  const filters = dateIssue ? ledgerFiltersWithoutDates(params) : ledgerFilters(params);
  const rawOffset = params.offset ?? "0";
  const offset = typeof rawOffset === "string" && /^\d+$/.test(rawOffset) ? Number(rawOffset) : -1;
  const validQuery = Boolean(filters) && Number.isSafeInteger(offset) && offset >= 0 && (offset <= 100000 || Boolean(filters?.beforeId || filters?.afterId));
  if (typeof params.organization !== "string") {
    await selectedOrganization(undefined, PAYMENTS_PATH, request);
    return <Unavailable />;
  }
  const clearHref = hasAppliedFilter(params) ? ledgerHref(params.organization, {}) : undefined;
  if (!validQuery || !filters) return <Unavailable clearHref={clearHref} />;
  const ledgerStream = dateIssue ? null : openPaymentLedger(params.organization, filters, offset);
  const projected = ledgerStream ? await ledgerStream.workspace : null;
  if (projected && !projected.ok) {
    if (projected.failure === "unauthenticated") redirect("/login");
    if (projected.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(params.organization, request);
      if (refused) {
        return <WorkspaceRefusal clearHref={clearHref} organization={refused.organization} workspace={refused.workspace} page="payments" title="Accès refusé" />;
      }
    }
    return <Unavailable clearHref={clearHref} denied={projected.failure === "forbidden"} retry={projected.failure !== "forbidden"} />;
  }
  const selection = projected?.ok
    ? { organization: projected.data.organization, organizationId: projected.data.organization.id, workspace: projected.data }
    : await selectedOwnerContext(params.organization, PAYMENTS_PATH, request);
  if ("failure" in selection) {
    if (selection.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(params.organization, request, selection);
      if (refused) {
        return <WorkspaceRefusal clearHref={clearHref} organization={refused.organization} workspace={refused.workspace} page="payments" title="Accès refusé" />;
      }
    }
    return <Unavailable clearHref={clearHref} denied={selection.failure === "forbidden"} retry={selection.failure !== "forbidden"} />;
  }
  const { organization, organizationId, workspace } = selection;
  const ledgerRequest = ledgerStream?.ledger ?? null;
  const selectedAuthUserId = filters.recordedByAuthUserId;
  const receivedFrom = dateIssue ? rawDate(params.receivedFrom) : filters.receivedFrom ?? "";
  const receivedTo = dateIssue ? rawDate(params.receivedTo) : filters.receivedTo ?? "";

  return (
    <WorkspaceShell organization={organization} workspace={workspace}>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization)} key={organizationId}>
        <section id="payments-region" tabIndex={-1} lang="fr-MA" aria-labelledby="payments-heading" className="flex flex-col gap-5">
          <PageHeader
            description="Tous les encaissements de la salle. Filtrez par site, encaisseur et date d’encaissement."
            headingId="payments-heading"
            title="Caisse"
            actions={<div className="flex flex-wrap gap-2"><ActionLink emphasis="secondary" href={`/dashboard/receipts?organization=${organizationId}`}>Retrouver un reçu</ActionLink><ActionLink emphasis="secondary" href={`/dashboard/cash-sessions?organization=${organizationId}${filters.siteId?`&site=${filters.siteId}`:""}`}>Remises et corrections</ActionLink></div>}
          />

          <LiveFilterForm manual key={JSON.stringify([organizationId, workspace.user.id, projected?.ok ? projected.data.accessFingerprint : null, filters.siteId, selectedAuthUserId])} className={filterBarClass}>
            <input type="hidden" name="organization" value={organizationId} />
            <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56" htmlFor="ledger-site">
              Site
              <NativeSelect id="ledger-site" name="siteId" defaultValue={filters.siteId ?? ""} className="h-11 w-full rounded-lg border border-border bg-background pr-9 pl-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                <option value="">Tous les sites</option>
                {organization.sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
              </NativeSelect>
            </label>
            {selectedAuthUserId ? (
              <Suspense fallback={<><input name="recordedByAuthUserId" type="hidden" value={selectedAuthUserId} /><Skeleton className="h-11 min-w-44 flex-1 sm:max-w-56" /></>}>
                <SelectedCollector ledgerRequest={ledgerRequest} organizationId={organizationId} selectedAuthUserId={selectedAuthUserId} request={request} />
              </Suspense>
            ) : <LedgerCollectorCombobox key={organizationId} organizationId={organizationId} selectedLabel="Auteur inconnu" />}
            <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56" htmlFor="ledger-received-from">
              Encaissé du
              <input type={ledgerDateInputType(receivedFrom)} id="ledger-received-from" name="receivedFrom" defaultValue={receivedFrom} aria-invalid={dateIssue?.field === "receivedFrom" || undefined} aria-describedby={dateIssue?.field === "receivedFrom" ? "ledger-date-issue" : undefined} className="h-11 w-full rounded-lg border border-border bg-background px-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none aria-invalid:border-destructive" />
            </label>
            <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56" htmlFor="ledger-received-to">
              Au
              <input type={ledgerDateInputType(receivedTo)} id="ledger-received-to" name="receivedTo" defaultValue={receivedTo} aria-invalid={dateIssue?.field === "receivedTo" || undefined} aria-describedby={dateIssue?.field === "receivedTo" ? "ledger-date-issue" : undefined} className="h-11 w-full rounded-lg border border-border bg-background px-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none aria-invalid:border-destructive" />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Statut
              <NativeSelect name="reversal" defaultValue={filters.reversal ?? ""} className="h-11 rounded-lg border border-border bg-background pr-9 pl-3">
                <option value="">Tous les paiements</option>
                <option value="active">Encaissés</option>
                <option value="reversed">Inversés</option>
              </NativeSelect>
            </label>
            <LedgerShortcuts appliedFrom={filters.receivedFrom ?? ""} appliedTo={filters.receivedTo ?? ""} />
            <Button type="submit">Appliquer les filtres</Button>
            {clearHref ? (
              <Link className={workspaceLinkClass} href={clearHref} prefetch={false} data-clear-filters>Réinitialiser</Link>
            ) : null}
            {dateIssue ? <DateIssueMessage issue={dateIssue} /> : null}
          </LiveFilterForm>

          {organization.role === "owner" ? <FeeTotals organizationId={organizationId} /> : null}
          {ledgerRequest ? (
            <Suspense fallback={<ListRowsSkeleton label="Chargement des encaissements" table />}>
              <LedgerRows ledgerRequest={ledgerRequest} organizationId={organizationId} organization={organization} filters={filters} offset={offset} />
            </Suspense>
          ) : null}
        </section>
      </CheckoutWorkspace>
    </WorkspaceShell>
  );
}

function LedgerRow({ item, organizationId, siteName, timeZone, canReverse }: {
  item: LedgerPayment;
  organizationId: string;
  siteName: string;
  timeZone: string;
  canReverse: boolean;
}) {
  const received = formatSiteDateTime(item.receivedAt, timeZone);
  const cashDue = cashStillDue(item.correction);
  const links = correctionLinkTexts(item.correction).map(text => <span className="mt-1 block text-xs text-muted-foreground tabular-nums" key={text}>{text}</span>);
  return (
    <tr aria-label={`${formatMad(item.amountMinor)} · ${received}`} className={phoneRows.row}>
      <td className={`${phoneRows.cell} ${phoneRows.wide} sm:whitespace-nowrap`}><time dateTime={item.receivedAt}>{received}</time></td>
      <td className={`${phoneRows.cell} font-semibold tabular-nums max-sm:order-first max-sm:text-base sm:text-right sm:whitespace-nowrap`}>{formatMad(item.amountMinor)}
        {item.receiptNumber ? <Link className="block text-xs font-normal underline max-sm:flex max-sm:min-h-11 max-sm:items-center" href={`/dashboard/receipts?organization=${organizationId}&number=${item.receiptNumber}`} prefetch={false}>Reçu {item.receiptNumber}</Link> : null}
        {item.insuranceAmountMinor ? <span className="block text-xs font-normal text-muted-foreground">
          Assurance : {formatMad(item.insuranceAmountMinor)}
          {item.membershipId ? <> · Abonnement : {formatMad((BigInt(item.amountMinor) - BigInt(item.insuranceAmountMinor) - feesTotal(item.fees)).toString())}</> : null}
        </span> : null}
        {item.fees?.map(fee => <span key={fee.id} className="block text-xs font-normal text-muted-foreground">{fee.name} · {fee.quantity} × {formatMad(fee.unitMinor)} · {formatMad(fee.amountMinor)}</span>)}
      </td>
      {item.memberCode ? (
        <td className={`${phoneRows.cell} ${phoneRows.wide} tabular-nums`}><span className={phoneRows.label}>Membre </span>{item.memberCode}</td>
      ) : (
        <td className={`${phoneRows.cell} max-sm:hidden`}><span aria-hidden="true">—</span><span className="sr-only">Code non disponible</span></td>
      )}
      <td className={`${phoneRows.cell} ${phoneRows.wide} sm:min-w-32`}>{siteName}</td>
      <td className={`${phoneRows.cell} ${phoneRows.wide}`}><span className={phoneRows.label}>Encaissé par </span>{item.recordedBy.displayName?.trim() || (item.recordedBy.role === "owner" ? "Propriétaire" : item.recordedBy.identified ? "Assistant" : "Auteur inconnu")}</td>
      {item.reversal ? (
        <td className={`${phoneRows.cell} ${phoneRows.wide} max-sm:order-first`}>
          <span className="flex flex-wrap items-center gap-1.5">
            <StatusPill label="Inversé" tone="caution" />
            {cashDue ? <StatusPill label={`À rendre : ${formatMad(cashDue)}`} tone="caution" /> : null}
          </span>
          <span className="mt-1 block break-words text-xs sm:min-w-40 sm:max-w-56 text-muted-foreground">
            Motif de l’inversion — {item.reversal.reason} · {formatSiteDateTime(item.reversal.reversedAt, timeZone)}
          </span>
          {links}
        </td>
      ) : (
        <td className={`${phoneRows.cell} max-sm:order-first`}><StatusPill label="Encaissé" tone="positive" />{links}</td>
      )}
      {canReverse && (
        <td className={`${phoneRows.cell} ${phoneRows.actions} ${phoneRows.pinned}`}>
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
            <CorrectionButton amountMinor={item.amountMinor} cancelled={item.reversal !== null} paymentId={item.id} receiptNumber={item.receiptNumber} />
            {item.reversal || !item.membershipId ? null : (
              <Button asChild className="h-9 px-3 text-sm max-sm:h-11" variant="ghost">
                <Link href={`/dashboard/memberships/${item.membershipId}?organization=${organizationId}`} prefetch={false}>Voir l’abonnement</Link>
              </Button>
            )}
          </div>
        </td>
      )}
    </tr>
  );
}

function rawDate(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

function DateIssueMessage({ issue }: { issue: LedgerDateIssue }) {
  return (
    <p id="ledger-date-issue" role="alert" className="basis-full text-sm font-medium text-destructive">
      {issue.message}
    </p>
  );
}

function Unavailable({ clearHref, embedded = false, denied = false, retry = false }: { clearHref?: string; embedded?: boolean; denied?: boolean; retry?: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen lang="fr-MA" embedded={embedded} eyebrow="Gymtrack · Espace de travail" title={denied ? "Accès refusé" : "Caisse indisponible"}
        lead={denied ? "Seul le propriétaire de la salle peut consulter la caisse." : retry ? "La liste des paiements n’a pas pu être chargée. Vos filtres sont conservés." : "Vérifiez les filtres ou réessayez depuis le tableau de bord."}
        width="wide">
        <div className="flex flex-wrap items-center gap-2">
          {retry ? <RetryLedger /> : null}
          {clearHref ? <ActionLink emphasis="secondary" href={clearHref}>Réinitialiser</ActionLink> : null}
          <ActionLink emphasis={retry ? "secondary" : "primary"} href="/dashboard">Retour au tableau de bord</ActionLink>
        </div>
      </AppScreen>
    </>
  );
}

async function SelectedCollector({ ledgerRequest, organizationId, selectedAuthUserId, request }: { ledgerRequest: Promise<LedgerRowsResult> | null; organizationId: string; selectedAuthUserId: string; request: ReturnType<typeof createCustomerApiRequester> }) {
    const ledger = ledgerRequest ? await ledgerRequest : null;
    if (ledger && !ledger.ok) return (
      <>
        <input name="recordedByAuthUserId" type="hidden" value={selectedAuthUserId} />
        <p className="text-sm text-muted-foreground">Filtre encaisseur conservé.</p>
      </>
    );
    const embedded = ledger?.data.selectedCollector;
    const collector = embedded === undefined ? await staffCollector(organizationId, selectedAuthUserId, request) : embedded;
    const label = collector?.authUserId.toLowerCase() === selectedAuthUserId.toLowerCase() ? collector.label : null;
    return <LedgerCollectorCombobox key={selectedAuthUserId} organizationId={organizationId} selectedAuthUserId={selectedAuthUserId} selectedLabel={label ?? "Auteur inconnu"} />;
}

async function staffCollector(organizationId: string, authUserId: string, request: ReturnType<typeof createCustomerApiRequester>) {
    const result = await resolveLedgerCollector(organizationId, authUserId, request);
    return result.ok ? result.collector : null;
}

async function LedgerRows({ ledgerRequest, organizationId, organization, filters, offset }: { ledgerRequest: Promise<LedgerRowsResult>; organizationId: string; organization: MeContextOrganization; filters: LedgerFilters; offset: number }) {
    const ledger = await ledgerRequest;
    if (!ledger.ok) {
      if (ledger.failure === "unauthenticated") redirect("/login");
      return <Unavailable embedded denied={ledger.failure === "forbidden"} retry={ledger.failure !== "forbidden"} />;
    }
  const canReverse = canReverseCash(organization);
  const sites = new Map(organization.sites.map(site => [site.id.toLowerCase(), site]));
  const first = ledger.data.items.at(0);
  const last = ledger.data.items.at(-1);
  const hasFilters = Boolean(filters.reversal || filters.siteId || filters.recordedByAuthUserId || filters.receivedFrom || filters.receivedTo);
  const period = ledgerPeriod(filters.receivedFrom, filters.receivedTo);
  return <>
      <p className="text-sm text-muted-foreground">Période affichée : {period}</p>
      {ledger.data.items.length ? (
        <Card className={phoneRows.frame}>
          <Table className={`${phoneRows.table} sm:min-w-[48rem]`}>
            <thead className={phoneRows.head}>
              <tr>{[...columns, ...(canReverse ? ["Actions"] : [])].map(column => <th key={column} scope="col" className={`px-4 py-3 font-medium whitespace-nowrap ${column === "Montant" ? "text-right" : column === "Actions" ? phoneRows.pinnedHead : ""}`}>{column}</th>)}</tr>
            </thead>
            <tbody className={phoneRows.body}>
              {ledger.data.items.map(item => {
                const site = sites.get(item.siteId.toLowerCase());
                const collectionSite = sites.get(item.collectedSiteId.toLowerCase());
                return <LedgerRow canReverse={canReverse} item={item} key={item.id} organizationId={organizationId} siteName={site?.name ?? item.siteId} timeZone={collectionSite?.timezone ?? site?.timezone ?? MOROCCO_TIME_ZONE} />;
              })}
            </tbody>
          </Table>
        </Card>
      ) : (
        <EmptyState
          description={filters.receivedFrom || filters.receivedTo ? `Aucun encaissement pour la période « ${period} ». Modifiez la période ou les filtres pour réessayer.` : hasFilters ? "Aucun encaissement ne correspond aux filtres sélectionnés." : "Les encaissements apparaîtront ici après la première collecte."}
          title="Aucun encaissement"
        />
      )}

      {offset || ledger.data.hasMore ? (
        <Pagination
          appearance="operational"
          label="Pages de la caisse"
          previous={offset > 0 ? ledgerHref(organizationId, { ...filters, afterId: undefined, beforeId: first?.id }, Math.max(0, offset - LEDGER_PAGE_SIZE)) : null}
          next={ledger.data.hasMore && last ? ledgerHref(organizationId, { ...filters, afterId: last.id, beforeId: undefined }, offset + LEDGER_PAGE_SIZE) : null}
        />
      ) : null}
  </>;
}
