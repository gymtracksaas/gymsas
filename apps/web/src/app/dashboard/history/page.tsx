import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import { NativeSelect } from "@/components/ui/select";
import { Table } from "@/components/ui/table";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { LiveFilterForm } from "../_components/live-filter-form";
import { phoneRows } from "../_components/phone-rows";
import { filterBarClass } from "../_components/record-ui";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { WorkspaceShell } from "../_components/workspace-shell";
import { hasAppliedFilter } from "../_lib/applied-filters";
import { selectedOrganization, selectedOwnerContext, selectedOwnerRead } from "../_lib/selected-organization";
import { ledgerDateInputType } from "../payments/contracts";
import { ledgerPeriod } from "../payments/ledger-date-period";
import { RetryLedger } from "../payments/ledger-retry";
import { HistoryActorCombobox } from "./actor-combobox";
import {
  HISTORY_CATEGORY_LABELS,
  HISTORY_PATH,
  historyHref,
  historyPageValidator,
  historyQuery,
  readHistoryFilters,
  type HistoryEntry,
  type HistoryFilterIssue,
  type HistoryFilters,
  type HistoryPage as HistoryPageData,
  type HistorySearchParams,
} from "./contracts";
import { historyDetails, historyLinks, historySentence, historySiteName, UNKNOWN_ACTOR_LABEL, type HistoryDetail } from "./sentences";

export const dynamic = "force-dynamic";

const columns = ["Date", "Action", "Site", "Fiche"];
const labelClass = "flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56";
const fieldClass = "h-11 w-full rounded-lg border border-border bg-background px-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none aria-invalid:border-destructive";
const selectClass = "h-11 w-full rounded-lg border border-border bg-background pr-9 pl-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

export default async function HistoryPage({ searchParams }: { searchParams: Promise<HistorySearchParams> }) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  if (typeof params.organization !== "string") {
    await selectedOrganization(undefined, HISTORY_PATH, request);
    return <Unavailable />;
  }
  const clearHref = hasAppliedFilter(params) ? historyHref(params.organization) : undefined;
  const parsed = readHistoryFilters(params);
  if (!parsed) return <Unavailable clearHref={clearHref} />;
  const { filters, issue } = parsed;

  const read = issue ? null : await selectedOwnerRead(params.organization, HISTORY_PATH, request, (organizationId) =>
    request<HistoryPageData>({
      path: `/history?${historyQuery(filters)}`,
      organizationId,
      validateResponse: historyPageValidator(filters.actorAuthUserId),
    }));
  const selection = read ?? await selectedOwnerContext(params.organization, HISTORY_PATH, request);
  if ("failure" in selection) {
    if (selection.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(params.organization, request, selection);
      if (refused) {
        return <WorkspaceRefusal clearHref={clearHref} organization={refused.organization} workspace={refused.workspace} page="history" title="Historique indisponible" />;
      }
    }
    return <Unavailable clearHref={clearHref} denied={selection.failure === "forbidden"} retry={selection.failure !== "forbidden" && selection.failure !== "validation"} />;
  }

  const { organization, organizationId } = selection;
  const workspace = "result" in selection ? selection.result.workspace : selection.workspace;
  const page = "result" in selection ? selection.result.data : null;
  const actorId = filters.actorAuthUserId;
  const actorLabel = page ? page.selectedActor?.name?.trim() || UNKNOWN_ACTOR_LABEL : "Personne sélectionnée";
  const from = typed(params.from);
  const to = typed(params.to);
  const invalidField = (field: HistoryFilterIssue["field"]) => issue?.field === field
    ? { "aria-invalid": true, "aria-describedby": "history-filter-issue" }
    : {};

  return (
    <WorkspaceShell organization={organization} workspace={workspace}>
      <section id="history-region" tabIndex={-1} lang="fr-MA" aria-labelledby="history-heading" className="flex flex-col gap-5">
        <PageHeader
          description="Les actions sensibles faites dans votre salle : qui a changé quoi, et quand. Personne ne peut modifier ni effacer ces lignes dans l’application."
          headingId="history-heading"
          title="Historique"
        />

        <LiveFilterForm manual pendingLabel="Actualisation de l’historique…" key={JSON.stringify([organizationId, filters.siteId, filters.category, actorId])} className={filterBarClass}>
          <input type="hidden" name="organization" value={organizationId} />
          <label className={labelClass} htmlFor="history-site">
            Site
            <NativeSelect id="history-site" name="siteId" defaultValue={filters.siteId ?? ""} className={selectClass}>
              <option value="">Tous les sites</option>
              {organization.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
            </NativeSelect>
          </label>
          <HistoryActorCombobox key={actorId ?? organizationId} organizationId={organizationId} selectedAuthUserId={actorId} selectedLabel={actorLabel} />
          <label className={labelClass} htmlFor="history-category">
            Type d’action
            <NativeSelect id="history-category" name="category" defaultValue={filters.category ?? ""} className={selectClass}>
              <option value="">Toutes les actions</option>
              {Object.entries(HISTORY_CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </NativeSelect>
          </label>
          <label className={labelClass} htmlFor="history-from">
            Du
            <input type={ledgerDateInputType(from)} id="history-from" name="from" defaultValue={from} className={fieldClass} {...invalidField("from")} />
          </label>
          <label className={labelClass} htmlFor="history-to">
            Au
            <input type={ledgerDateInputType(to)} id="history-to" name="to" defaultValue={to} className={fieldClass} {...invalidField("to")} />
          </label>
          <label className={labelClass} htmlFor="history-member">
            Membre
            <input type="text" id="history-member" name="member" defaultValue={typed(params.member)} autoComplete="off" maxLength={30} placeholder="124 ou GT-000255" className={fieldClass} {...invalidField("member")} />
          </label>
          <Button type="submit">Appliquer les filtres</Button>
          {clearHref ? <Link className={workspaceLinkClass} href={clearHref} prefetch={false} data-clear-filters>Réinitialiser</Link> : null}
          {issue ? <p id="history-filter-issue" role="alert" className="basis-full text-sm font-medium text-destructive">{issue.message}</p> : null}
        </LiveFilterForm>

        {page ? <HistoryRows page={page} organization={organization} filters={filters} filtered={clearHref !== undefined} /> : null}
      </section>
    </WorkspaceShell>
  );
}

function typed(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

function HistoryRows({ page, organization, filters, filtered }: {
  page: HistoryPageData;
  organization: MeContextOrganization;
  filters: HistoryFilters;
  filtered: boolean;
}) {
  const first = page.items.at(0);
  const last = page.items.at(-1);
  const onOtherPage = Boolean(filters.afterId || filters.beforeId);
  const newest = { ...filters, afterId: undefined, beforeId: undefined };
  return (
    <>
      <p className="text-sm text-muted-foreground">Période affichée : {ledgerPeriod(filters.from, filters.to)}</p>
      {page.items.length ? (
        <Card className={phoneRows.frame}>
          <Table className={`${phoneRows.table} sm:min-w-[48rem]`}>
            <thead className={phoneRows.head}>
              <tr>{columns.map((column) => <th key={column} scope="col" className="px-4 py-3 font-medium whitespace-nowrap">{column}</th>)}</tr>
            </thead>
            <tbody className={phoneRows.body}>
              {page.items.map((entry) => <HistoryRow entry={entry} key={entry.id} organization={organization} />)}
            </tbody>
          </Table>
        </Card>
      ) : (
        <EmptyState
          action={onOtherPage ? <ActionLink emphasis="secondary" href={historyHref(organization.id, newest)}>Voir les actions les plus récentes</ActionLink> : undefined}
          description={onOtherPage
            ? "Il n’y a plus d’action sur cette page."
            : filtered
              ? "Aucune action ne correspond aux filtres sélectionnés."
              : "Les prochaines actions sensibles, comme une fiche modifiée ou un paiement inversé, apparaîtront ici."}
          title="Aucune action"
        />
      )}
      {(page.hasNewer && first) || (page.hasOlder && last) ? (
        <Pagination
          appearance="operational"
          label="Pages de l’historique"
          previous={page.hasNewer && first ? historyHref(organization.id, { ...newest, beforeId: first.id }) : null}
          next={page.hasOlder && last ? historyHref(organization.id, { ...newest, afterId: last.id }) : null}
        />
      ) : null}
    </>
  );
}

function HistoryRow({ entry, organization }: { entry: HistoryEntry; organization: MeContextOrganization }) {
  const { sites } = organization;
  const site = entry.siteId === null ? undefined : sites.find(({ id }) => id.toLowerCase() === entry.siteId?.toLowerCase());
  const date = formatSiteDateTime(entry.createdAt, site?.timezone ?? MOROCCO_TIME_ZONE);
  const sentence = historySentence(entry, sites);
  const details = historyDetails(entry, sites);
  const links = historyLinks(entry, organization.id, sites);
  return (
    <tr aria-label={`${sentence} · ${date}`} className={`${phoneRows.row} align-top`}>
      <td className={`${phoneRows.cell} ${phoneRows.wide} max-sm:text-muted-foreground sm:whitespace-nowrap`}><time dateTime={entry.createdAt}>{date}</time></td>
      <td className={`${phoneRows.cell} ${phoneRows.wide} max-sm:order-first sm:min-w-72`}>
        <p className="font-medium break-words">{sentence}</p>
        {details.length ? (
          <dl className="mt-1.5 flex flex-col gap-1 text-muted-foreground">
            {details.map((detail, index) => (
              <div className="min-w-0 [overflow-wrap:anywhere]" key={index}>
                <dt className="inline">{detail.label} : </dt>
                <dd className="inline text-foreground"><DetailValue detail={detail} /></dd>
              </div>
            ))}
          </dl>
        ) : null}
      </td>
      <td className={`${phoneRows.cell} ${phoneRows.wide} sm:min-w-32`}><span className={phoneRows.label}>Site : </span>{historySiteName(entry.siteId, sites)}</td>
      <td className={`${phoneRows.cell} ${phoneRows.actions}`}>
        {links.length ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {links.map((link) => (
              <Button asChild className="h-9 px-3 text-sm max-sm:h-11" key={link.label} variant="ghost">
                <Link href={link.href} prefetch={false}>{link.label}</Link>
              </Button>
            ))}
          </div>
        ) : null}
      </td>
    </tr>
  );
}

function DetailValue({ detail }: { detail: HistoryDetail }) {
  if (detail.kind === "value") return detail.value;
  return (
    <>
      <span className="sr-only">avant : </span>
      <span className="text-muted-foreground">{detail.from}</span>
      <span aria-hidden="true"> → </span>
      <span className="sr-only">, après : </span>
      <span>{detail.to}</span>
    </>
  );
}

function Unavailable({ clearHref, denied = false, retry = false }: { clearHref?: string; denied?: boolean; retry?: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen lang="fr-MA" eyebrow={APP_EYEBROW} title={denied ? "Accès refusé" : "Historique indisponible"}
        lead={denied
          ? "Seul le propriétaire de la salle peut consulter l’historique."
          : retry
            ? "L’historique n’a pas pu être chargé. Vos filtres sont conservés."
            : "Vérifiez les filtres ou réessayez depuis le tableau de bord."}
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
