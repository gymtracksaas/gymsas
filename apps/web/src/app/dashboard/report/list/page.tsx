import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Card } from "@/components/ui/card";
import { Table } from "@/components/ui/table";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { formatSignedMad, formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import { reasonLabels } from "../../_components/member-answer/contracts";
import { phoneRows } from "../../_components/phone-rows";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { selectedOwnerRead } from "../../_lib/selected-organization";
import {
  isReportMonth,
  isReportNumber,
  lineDetail,
  monthLabel,
  parseReportList,
  REPORT_LIST_PATH,
  REPORT_PATH,
  reportHref,
  reportNumber,
  type ReportLine,
  type ReportList,
  type ReportNumber,
} from "../contracts";
import { reasonLabel } from "../report-sections";
import { ReportUnavailable } from "../unavailable";

export const dynamic = "force-dynamic";

type Params = Partial<Record<"organization" | "month" | "siteId" | "number" | "item" | "offset", string | string[]>>;

export default async function ReportListPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { month, number, siteId, item, offset } = params;
  const resetHref = typeof params.organization === "string" ? reportHref(REPORT_PATH, params.organization, {}) : undefined;
  if (!isReportMonth(month) || !isReportNumber(number) || Array.isArray(siteId) || Array.isArray(item) || Array.isArray(offset)
    || (offset !== undefined && !/^\d{1,7}$/.test(offset))) return <ReportUnavailable href={resetHref} />;
  const query = new URLSearchParams(Object.entries({ month, number, siteId, item, offset })
    .filter((entry): entry is [string, string] => Boolean(entry[1])));
  const request = createCustomerApiRequester();
  const read = await selectedOwnerRead(params.organization, REPORT_PATH, request, (organizationId) =>
    request<ReportList>({ path: `/monthly-report/list?${query}`, organizationId, validateResponse: parseReportList }));
  if ("failure" in read) {
    if (read.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(params.organization, request, read);
      if (refused) return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="report" title="Rapport mensuel indisponible" />;
      return <ReportUnavailable denied />;
    }
    return <ReportUnavailable href={resetHref} retry={read.failure !== "validation"} />;
  }

  const { organization, organizationId, result } = read;
  const list = result.data;
  const site = siteId ? organization.sites.find(({ id }) => id.toLowerCase() === siteId.toLowerCase()) : undefined;
  const page = (value: number) => reportHref(REPORT_LIST_PATH, organizationId, { month, number, siteId, item, offset: value || null });
  const { offset: start, limit, lines, items } = list;
  return (
    <WorkspaceShell organization={organization} workspace={result.workspace}>
      <section lang="fr-MA" aria-labelledby="report-list-heading" className="flex flex-col gap-5">
        <PageHeader
          back={{ href: reportHref(REPORT_PATH, organizationId, { month, siteId }), label: "Rapport mensuel" }}
          description={`${monthLabel(month)} · ${site?.name ?? "Tous les sites"}`}
          headingId="report-list-heading"
          title={listTitle(number, item, items)}
        />
        {!list.available ? (
          <EmptyState title="Non disponible" description="L’application n’enregistrait pas encore cette information pendant ce mois." />
        ) : items.length === 0 ? (
          <EmptyState title="Aucune ligne" description={lines ? "Il n’y a plus de ligne sur cette page." : "Il n’y a rien à montrer pour ce mois et ce site."}
            action={lines ? <ActionLink emphasis="secondary" href={page(0)}>Revenir au début de la liste</ActionLink> : undefined} />
        ) : (
          <>
            <p className="text-sm text-muted-foreground tabular-nums">{summary(number, list)}</p>
            <Lines items={items} money={reportNumber(number).kind !== "count"} organization={organization} />
          </>
        )}
        {items.length && lines > limit ? (
          <Pagination
            label="Pages de la liste"
            previous={start > 0 ? page(Math.max(0, start - limit)) : null}
            next={start + items.length < lines ? page(start + limit) : null}
          >{`${start + 1} à ${start + items.length} sur ${lines}`}</Pagination>
        ) : null}
      </section>
    </WorkspaceShell>
  );
}

function listTitle(number: ReportNumber, item: string | undefined, items: readonly ReportLine[]): string {
  const { title } = reportNumber(number);
  if (!item) return title;
  const name = number === "departures" ? reasonLabel(item) : items[0]?.label;
  return name ? `${title} : ${name}` : title;
}

function summary(number: ReportNumber, { lines, count, amountMinor }: ReportList): string {
  const rows = `${lines} ${lines > 1 ? "lignes" : "ligne"}`;
  const { kind } = reportNumber(number);
  if (kind === "count") return rows;
  const total = `${rows} · total ${formatSignedMad(amountMinor)}`;
  return kind === "used" ? `Utilisée ${count} fois · ${total}` : total;
}

function Lines({ items, money, organization }: { items: readonly ReportLine[]; money: boolean; organization: MeContextOrganization }) {
  return (
    <Card className={phoneRows.frame}>
      <Table className={phoneRows.table}>
        <thead className={phoneRows.head}>
          <tr>
            {["Date", "Membre", "Détail", "Site"].map((column) => <th key={column} scope="col" className="px-4 py-3 font-medium whitespace-nowrap">{column}</th>)}
            {money ? <th scope="col" className="px-4 py-3 text-right font-medium">Montant</th> : null}
          </tr>
        </thead>
        <tbody className={phoneRows.body}>
          {items.map((line, index) => {
            const site = organization.sites.find(({ id }) => id.toLowerCase() === line.siteId.toLowerCase());
            const date = formatSiteDateTime(line.occurredAt, site?.timezone ?? MOROCCO_TIME_ZONE);
            const detail = lineDetail(line, reasonLabels);
            return (
              <tr key={`${line.sourceId}:${line.metric}:${index}`} aria-label={`${line.member?.name ?? detail} · ${date}`} className={phoneRows.row}>
                <td className={`${phoneRows.cell} ${phoneRows.wide} max-sm:text-muted-foreground sm:whitespace-nowrap`}><time dateTime={line.occurredAt}>{date}</time></td>
                <td className={`${phoneRows.cell} ${phoneRows.wide} max-sm:order-first`}>
                  {line.member ? (
                    <Link className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 sm:min-h-0" href={`/dashboard/members/${line.member.id}?organization=${organization.id}`} prefetch={false}>{`${line.member.name} · ${line.member.code}`}</Link>
                  ) : <span className="text-muted-foreground">Aucun membre</span>}
                </td>
                <td className={`${phoneRows.cell} ${phoneRows.wide}`}>{detail}</td>
                <td className={phoneRows.cell}><span className={phoneRows.label}>Site : </span>{site?.name ?? "Site inconnu"}</td>
                {money ? <td className={`${phoneRows.cell} text-right font-medium whitespace-nowrap tabular-nums`}>{formatSignedMad(line.amountMinor)}</td> : null}
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Card>
  );
}
