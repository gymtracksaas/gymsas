import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { LiveFilterForm } from "../_components/live-filter-form";
import { filterBarClass } from "../_components/record-ui";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedOwnerRead } from "../_lib/selected-organization";
import {
  currentMonth,
  isEmptyMonth,
  isReportMonth,
  monthBefore,
  monthChoices,
  monthLabel,
  parseMonthlyReport,
  REPORT_PATH,
  reportHref,
  type MonthlyReport,
} from "./contracts";
import { ReportDownload } from "./report-download";
import { ReportSections } from "./report-sections";
import { ReportUnavailable } from "./unavailable";

export const dynamic = "force-dynamic";

type Params = { organization?: string | string[]; month?: string | string[]; siteId?: string | string[] };

const labelClass = "flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-64";
const selectClass = "h-11 w-full rounded-lg border border-border bg-background pr-9 pl-3 text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

export default async function ReportPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const month = params.month ?? monthBefore(currentMonth());
  const resetHref = typeof params.organization === "string" ? reportHref(REPORT_PATH, params.organization, {}) : undefined;
  if (!isReportMonth(month) || Array.isArray(params.siteId)) return <ReportUnavailable href={resetHref} />;
  const request = createCustomerApiRequester();
  const read = await selectedOwnerRead(params.organization, REPORT_PATH, request, (organizationId) =>
    request<MonthlyReport>({ path: `/monthly-report?month=${month}`, organizationId, validateResponse: parseMonthlyReport }));
  if ("failure" in read) {
    if (read.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(params.organization, request, read);
      if (refused) return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="report" title="Rapport mensuel indisponible" />;
      return <ReportUnavailable denied />;
    }
    return <ReportUnavailable href={resetHref} retry={read.failure !== "validation"} />;
  }

  const { organization, organizationId, result } = read;
  const report = result.data;
  const siteId = params.siteId?.toLowerCase() || null;
  const numbers = siteId ? report.sites.find(({ id }) => id.toLowerCase() === siteId)?.report : report.total;
  const before = siteId ? report.previous.sites.find(({ id }) => id.toLowerCase() === siteId)?.report : report.previous.total;
  if (!numbers || !before) return <ReportUnavailable href={resetHref} />;

  return (
    <WorkspaceShell organization={organization} workspace={result.workspace}>
      <section lang="fr-MA" aria-labelledby="report-heading" className="flex flex-col gap-5">
        <PageHeader
          description="Ce qui a changé dans votre salle pendant un mois. Ouvrez un nombre pour voir les lignes derrière."
          headingId="report-heading"
          status={report.finished ? undefined : <Badge className="border-border bg-muted px-2.5 py-0.5 text-foreground">Mois en cours</Badge>}
          title="Rapport mensuel"
        />
        <LiveFilterForm manual pendingLabel="Actualisation du rapport…" key={`${organizationId}:${month}:${siteId}`} className={filterBarClass}>
          <input type="hidden" name="organization" value={organizationId} />
          <label className={labelClass} htmlFor="report-month">
            Mois
            <NativeSelect id="report-month" name="month" defaultValue={month} className={selectClass}>
              {monthChoices(month).map((value) => <option key={value} value={value}>{monthLabel(value)}</option>)}
            </NativeSelect>
          </label>
          <label className={labelClass} htmlFor="report-site">
            Site
            <NativeSelect id="report-site" name="siteId" defaultValue={siteId ?? ""} className={selectClass}>
              <option value="">Tous les sites</option>
              {organization.sites.map((site) => <option key={site.id} value={site.id.toLowerCase()}>{site.name}</option>)}
            </NativeSelect>
          </label>
          <Button type="submit">Afficher</Button>
        </LiveFilterForm>
        <p className="text-sm text-muted-foreground">{comparisonSentence(report)}</p>
        <ReportDownload key={`file:${organizationId}:${month}:${siteId}`} organizationId={organizationId} month={month} siteId={siteId} />
        {isEmptyMonth(numbers) && isEmptyMonth(before) ? (
          <EmptyState title="Aucune activité" description={`Aucun paiement, membre ou impayé à montrer pour ${monthLabel(month)}.`} />
        ) : (
          <ReportSections report={numbers} before={before} hasInsurance={report.hasInsurance} organizationId={organizationId} month={month} siteId={siteId} />
        )}
      </section>
    </WorkspaceShell>
  );
}

function comparisonSentence({ previous }: MonthlyReport): string {
  const before = monthLabel(previous.month);
  const ofBefore = /^[aeiou]/.test(before) ? `d’${before}` : `de ${before}`;
  if (previous.days === null) return `« Avant » est le mois entier d’avant : ${before}.`;
  return previous.days === 1
    ? `Le mois n’est pas terminé. « Avant » est le premier jour seulement ${ofBefore}.`
    : `Le mois n’est pas terminé. « Avant » est seulement les ${previous.days} premiers jours ${ofBefore}.`;
}
