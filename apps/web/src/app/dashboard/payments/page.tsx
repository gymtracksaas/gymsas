import { Pagination } from "@/components/pagination";
import { Badge } from "@/components/ui/badge";
import { Table } from "@/components/ui/table";
import { NativeSelect } from "@/components/ui/select";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { canReverseCash } from "../deadlines/contracts";
import { checkoutCapabilities } from "../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../deadlines/checkout-workspace";
import { formatMad, formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { LiveFilterForm } from "../_components/live-filter-form";
import { ListRowsSkeleton } from "../_components/loading-skeletons";
import { Skeleton } from "@/components/ui/skeleton";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedOwnerContext, selectedOwnerRead } from "@/app/dashboard/_lib/selected-organization";
import { ledgerDateInputType, ledgerDateIssue, ledgerFilters, ledgerFiltersWithoutDates, ledgerHref, type LedgerDateIssue, type LedgerFilters, type LedgerPayment, type LedgerSearchParams } from "./contracts";
import { LEDGER_PAGE_SIZE, listPayments, PAYMENTS_PATH, resolveLedgerCollector } from "./data";
import { LedgerCollectorCombobox } from "./collector-combobox";
import { ReversePaymentController, ReversePaymentTrigger } from "./reverse-dialog";

export const dynamic = "force-dynamic";

const columns = ["Reçu le", "Montant", "Site", "Encaissé par", "État"];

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
  const validQuery = Boolean(filters) && Number.isSafeInteger(offset) && offset >= 0 && offset <= 100000;
  const collector: { request: ReturnType<typeof resolveLedgerCollector> | null } = { request: null };
  const selection = dateIssue && validQuery
    ? await selectedOwnerContext(params.organization, PAYMENTS_PATH, request)
    : await selectedOwnerRead(params.organization, PAYMENTS_PATH, request, (selectedId) => {
      if (!validQuery || !filters) return Promise.resolve({ ok: false as const, failure: "validation" as const });
      const ledger = listPayments(selectedId, filters, offset, request);
      if (filters.recordedByAuthUserId) collector.request = resolveLedgerCollector(selectedId, filters.recordedByAuthUserId, request);
      return ledger;
    });
  if ("failure" in selection) return <Unavailable denied={selection.failure === "forbidden"} />;
  if (!filters) return <Unavailable />;
  const { organization, organizationId } = selection;
  const workspace = "workspace" in selection ? selection.workspace : selection.result.workspace;
  const ledgerRequest = "result" in selection ? Promise.resolve(selection.result) : null;
  if (!ledgerRequest && filters.recordedByAuthUserId) {
    collector.request = resolveLedgerCollector(organizationId, filters.recordedByAuthUserId, request);
  }
  const selectedCollectorRequest = collector.request;
  const selectedAuthUserId = filters.recordedByAuthUserId;
  const receivedFrom = dateIssue ? rawDate(params.receivedFrom) : filters.receivedFrom ?? "";
  const receivedTo = dateIssue ? rawDate(params.receivedTo) : filters.receivedTo ?? "";

  return (
    <WorkspaceShell organization={organization} workspace={workspace} trail={[{ label: "Caisse" }]}>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization)} key={organizationId}>
        <ReversePaymentController organizationId={organizationId} cashPinRequired={organization.cashPinRequired} hasCashPin={organization.hasCashPin}>
          <section id="payments-region" tabIndex={-1} lang="fr-MA" aria-labelledby="payments-heading" className="flex flex-col gap-5">
            <PageHeader
              description="Tous les encaissements de l’organisation. Filtrez par site, encaisseur et date d’encaissement."
              headingId="payments-heading"
              title="Caisse"
            />

            <LiveFilterForm className="flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-card p-4 sm:p-5">
              <input type="hidden" name="organization" value={organizationId} />
              <label className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56" htmlFor="ledger-site">
                Site
                <NativeSelect id="ledger-site" name="siteId" defaultValue={filters.siteId ?? ""} className="h-11 w-full rounded-lg border border-border bg-background px-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
                  <option value="">Tous les sites</option>
                  {organization.sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
                </NativeSelect>
              </label>
              {selectedAuthUserId ? (
                <Suspense fallback={<><input name="recordedByAuthUserId" type="hidden" value={selectedAuthUserId} /><Skeleton className="h-11 min-w-44 flex-1 sm:max-w-56" /></>}>
                  <SelectedCollector ledgerRequest={ledgerRequest ?? Promise.resolve({ ok: true })} selectedCollectorRequest={selectedCollectorRequest} organizationId={organizationId} selectedAuthUserId={selectedAuthUserId} />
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
              {dateIssue ? <DateIssueMessage issue={dateIssue} /> : null}
            </LiveFilterForm>

            {ledgerRequest ? (
              <Suspense fallback={<ListRowsSkeleton label="Chargement des encaissements" table />}>
                <LedgerRows ledgerRequest={ledgerRequest} organizationId={organizationId} organization={organization} filters={filters} offset={offset} />
              </Suspense>
            ) : null}
          </section>
        </ReversePaymentController>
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
  return (
    <tr>
      <td className="whitespace-nowrap px-4 py-3"><time dateTime={item.receivedAt}>{received}</time></td>
      <td className="whitespace-nowrap px-4 py-3 font-medium">{formatMad(item.amountMinor)}</td>
      <td className="px-4 py-3">{siteName}</td>
      <td className="px-4 py-3">{item.recordedBy.displayName?.trim() || (item.recordedBy.role === "owner" ? "Owner" : item.recordedBy.identified ? "Assistant" : "Auteur inconnu")}</td>
      {item.reversal ? (
        <td className="px-4 py-3">
          <Badge className="border-warning-border bg-warning/40 px-2 py-0.5 font-medium text-warning-foreground">Inversé</Badge>
          <span className="mt-1 block max-w-[16rem] break-words text-xs text-muted-foreground">
            {item.reversal.reason} · {formatSiteDateTime(item.reversal.reversedAt, timeZone)}
          </span>
        </td>
      ) : (
        <td className="whitespace-nowrap px-4 py-3">Encaissé</td>
      )}
      {canReverse && (
        <td className="px-4 py-3">
          {item.reversal ? null : (
            <div className="flex min-w-0 flex-wrap gap-2">
              <ReversePaymentTrigger amountMinor={item.amountMinor} paymentId={item.id} />
              <Link className="inline-flex min-h-9 items-center rounded-lg border border-border px-3 text-sm font-medium no-underline transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none max-sm:min-h-11"
                href={`/dashboard/memberships/${item.membershipId}?organization=${organizationId}`} prefetch={false}>
                Voir l’abonnement
              </Link>
            </div>
          )}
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

function Unavailable({ embedded = false, denied = false }: { embedded?: boolean; denied?: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen lang="fr-MA" embedded={embedded} eyebrow="Gymtrack · Espace de travail" title={denied ? "Accès refusé" : "Caisse indisponible"}
        lead={denied ? "Seul le propriétaire de l’organisation peut consulter la caisse." : "Vérifiez les filtres ou réessayez depuis le tableau de bord."}
        width="wide">
        <ActionLink emphasis="primary" href="/dashboard">Retour au tableau de bord</ActionLink>
      </AppScreen>
    </>
  );
}

async function SelectedCollector({ ledgerRequest, selectedCollectorRequest, organizationId, selectedAuthUserId }: { ledgerRequest: Promise<{ ok: boolean }>; selectedCollectorRequest: ReturnType<typeof resolveLedgerCollector> | null; organizationId: string; selectedAuthUserId: string }) {
    const [ledger, selectedCollector] = await Promise.all([ledgerRequest, selectedCollectorRequest]);
    if (!ledger.ok) return null;
    const label = selectedCollector?.ok ? selectedCollector.collector?.label : null;
    return <LedgerCollectorCombobox key={organizationId} organizationId={organizationId} selectedAuthUserId={selectedAuthUserId} selectedLabel={label ?? "Auteur inconnu"} />;
}

async function LedgerRows({ ledgerRequest, organizationId, organization, filters, offset }: { ledgerRequest: ReturnType<typeof listPayments>; organizationId: string; organization: MeContextOrganization; filters: LedgerFilters; offset: number }) {
    const ledger = await ledgerRequest;
    if (!ledger.ok) {
      if (ledger.failure === "unauthenticated") redirect("/login");
      return <Unavailable embedded denied={ledger.failure === "forbidden"} />;
    }
  const canReverse = canReverseCash(organization);
  const sites = new Map(organization.sites.map(site => [site.id.toLowerCase(), site]));
  const hasFilters = Boolean(filters.siteId || filters.recordedByAuthUserId || filters.receivedFrom || filters.receivedTo);
  return <>
      {ledger.data.items.length ? (
        <Card className="gap-0 overflow-x-auto rounded-2xl p-0">
          <Table className="w-full min-w-[48rem] text-left text-sm">
            <thead className="border-b border-border bg-muted/50 text-muted-foreground">
              <tr>{[...columns, ...(canReverse ? ["Actions"] : [])].map(column => <th key={column} scope="col" className="px-4 py-3 font-medium">{column}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-border">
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
          description={hasFilters ? "Aucun encaissement ne correspond aux filtres sélectionnés." : "Les encaissements apparaîtront ici après la première collecte."}
          title="Aucun encaissement"
        />
      )}

      {offset || ledger.data.hasMore ? (
        <Pagination
          appearance="operational"
          label="Pages de la caisse"
          previous={offset > 0 ? ledgerHref(organizationId, filters, Math.max(0, offset - LEDGER_PAGE_SIZE)) : null}
          next={ledger.data.hasMore && offset < 100000 ? ledgerHref(organizationId, filters, Math.min(100000, offset + LEDGER_PAGE_SIZE)) : null}
        />
      ) : null}
  </>;
}
