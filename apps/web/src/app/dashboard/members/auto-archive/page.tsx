import Link from "next/link";
import { notFound } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { formatSiteDate } from "@/lib/format";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { InitialsMark, ReadOnlyNotice, RecordLink, recordListClass, recordRowClass } from "../../_components/record-ui";
import { selectedOwnerRead } from "../../_lib/selected-organization";
import { memberDetailHref, memberListHref, memberSiteName } from "../contracts";
import { archivedOn } from "../member-archive";
import { AutoArchiveFeedback } from "./_components/auto-archive-feedback";
import { AutoArchiveKeepButton } from "./_components/keep-button";
import { AutoArchiveFailure } from "./_components/auto-archive-state";
import {
  AUTO_ARCHIVE_LIMIT,
  AUTO_ARCHIVE_PATH,
  autoArchiveArchivedQuery,
  autoArchiveHref,
  autoArchivePageValidator,
  autoArchiveReasonText,
  autoArchiveTotalText,
  autoArchiveUpcomingQuery,
  parseAutoArchiveQuery,
  type AutoArchiveArchivedPage,
  type AutoArchivePageData,
  type AutoArchiveSearchParams,
  type AutoArchiveUpcomingPage,
} from "./contracts";

export const dynamic = "force-dynamic";

export default async function AutoArchivePage({ searchParams }: { searchParams: Promise<AutoArchiveSearchParams> }) {
  const params = await searchParams;
  const query = parseAutoArchiveQuery(params);
  if (!query) return <AutoArchiveFailure failure="validation" />;

  const request = createCustomerApiRequester();
  const path = query.view === "archived"
    ? `/members/auto-archive/archived?${autoArchiveArchivedQuery(query.date, query.after)}`
    : `/members/auto-archive/upcoming?${autoArchiveUpcomingQuery(query.after)}`;
  const selection = await selectedOwnerRead<AutoArchivePageData>(
    params.organization,
    AUTO_ARCHIVE_PATH,
    request,
    (organizationId) =>
      request<AutoArchivePageData>({
        path,
        organizationId,
        validateResponse: autoArchivePageValidator(query.view, AUTO_ARCHIVE_LIMIT),
      }),
  );
  if ("failure" in selection) {
    if (selection.failure === "not-found") notFound();
    if (selection.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(params.organization, request, selection);
      if (refused) {
        return (
          <WorkspaceRefusal
            message="Seul le propriétaire de la salle peut ouvrir l’archivage automatique."
            organization={refused.organization}
            page="members"
            title="Accès refusé"
            workspace={refused.workspace}
          />
        );
      }
    }
    return <AutoArchiveFailure failure={selection.failure} />;
  }

  const organization = selection.organization;
  const organizationId = selection.organizationId;
  const data = selection.result.data;
  const readOnly = organization.status !== "active";
  const upcomingHref = autoArchiveHref(organizationId, "upcoming");
  const archivedHref = autoArchiveHref(organizationId, "archived", { date: query.date });

  return (
    <WorkspaceShell organization={organization} workspace={selection.result.workspace}>
      <section aria-labelledby="auto-archive-heading" className="flex flex-col gap-5" lang="fr-MA">
        <PageHeader
          back={{ href: memberListHref(organizationId), label: "Retour aux membres" }}
          description="Les membres sans abonnement depuis 6 mois sont archivés automatiquement, sans action de votre part. Rien n’est supprimé : les montants impayés restent sur la fiche et « Réactiver » annule l’archivage."
          headingId="auto-archive-heading"
          title="Archivage automatique"
        />

        <nav aria-label="Vues de l’archivage automatique" className="flex flex-wrap gap-2">
          <Button asChild size="operational" variant={data.view === "upcoming" ? "default" : "outline"}>
            <Link
              aria-current={data.view === "upcoming" ? "page" : undefined}
              href={upcomingHref}
              prefetch={false}
            >
              À venir
            </Link>
          </Button>
          <Button asChild size="operational" variant={data.view === "archived" ? "default" : "outline"}>
            <Link
              aria-current={data.view === "archived" ? "page" : undefined}
              href={archivedHref}
              prefetch={false}
            >
              Archivés
            </Link>
          </Button>
        </nav>

        {readOnly && data.view === "upcoming" ? (
          <ReadOnlyNotice>
            Cette salle est en lecture seule. La liste reste consultable, mais vous ne pouvez pas garder un membre tant que la salle n’est pas active.
          </ReadOnlyNotice>
        ) : null}

        {data.view === "archived" ? (
          <ArchivedList
            date={query.date}
            organization={organization}
            organizationId={organizationId}
            page={data.page}
          />
        ) : (
          <UpcomingList
            canKeep={!readOnly}
            organization={organization}
            organizationId={organizationId}
            page={data.page}
          />
        )}
      </section>
    </WorkspaceShell>
  );
}

function UpcomingList({
  canKeep,
  organization,
  organizationId,
  page,
}: {
  canKeep: boolean;
  organization: MeContextOrganization;
  organizationId: string;
  page: AutoArchiveUpcomingPage;
}) {
  const next = page.nextCursor
    ? autoArchiveHref(organizationId, "upcoming", { after: page.nextCursor })
    : null;
  return (
    <AutoArchiveFeedback>
      <div className="flex flex-col gap-4">
        {page.total > 0 ? (
          <p className="text-sm font-medium text-foreground">{autoArchiveTotalText(page.total)}</p>
        ) : null}
        {page.items.length === 0 ? (
          <EmptyState
            action={page.total > 0 ? (
              <Button asChild size="operational" variant="outline">
                <Link href={autoArchiveHref(organizationId)} prefetch={false}>Revenir au début de la liste</Link>
              </Button>
            ) : undefined}
            description={page.total > 0
              ? "Les autres membres concernés sont au début de la liste."
              : "Les membres sans abonnement depuis 6 mois apparaîtront ici avant leur archivage automatique."}
            title={page.total > 0 ? "Aucun autre membre sur cette page" : "Aucun membre à archiver"}
          />
        ) : (
          <ul className={recordListClass}>
            {page.items.map((item) => (
              <li className={`${recordRowClass} flex-wrap sm:flex-nowrap`} key={item.memberId}>
                <InitialsMark name={item.fullName} />
                <div className="min-w-0 flex-1">
                  <p className="min-w-0 break-words">
                    <span className="font-medium">{item.fullName}</span>{" "}
                    <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">{item.memberCode}</span>
                  </p>
                  <p className="mt-0.5 text-sm break-words text-muted-foreground">
                    {memberSiteName(organization, item.siteId)} ·{" "}
                    <span className="tabular-nums">Archivage prévu le {formatSiteDate(item.archiveOn)}</span>
                  </p>
                  <p className="mt-0.5 text-sm text-muted-foreground">{autoArchiveReasonText(item)}</p>
                </div>
                {canKeep ? <AutoArchiveKeepButton memberId={item.memberId} memberName={item.fullName} organizationId={organizationId} /> : null}
                <RecordLink href={memberDetailHref(item.memberId, organizationId)} scroll={false}>Voir le membre</RecordLink>
              </li>
            ))}
          </ul>
        )}
        {next ? (
          <Pagination
            appearance="operational"
            label="Pages des archivages automatiques"
            next={next}
            nextLabel="Suite"
          />
        ) : null}
      </div>
    </AutoArchiveFeedback>
  );
}

function ArchivedList({
  date,
  organization,
  organizationId,
  page,
}: {
  date: string | null;
  organization: MeContextOrganization;
  organizationId: string;
  page: AutoArchiveArchivedPage;
}) {
  const next = page.nextCursor
    ? autoArchiveHref(organizationId, "archived", { date, after: page.nextCursor })
    : null;
  return (
    <div className="flex flex-col gap-4">
      {date ? (
        <p className="text-sm text-muted-foreground">
          Archivages automatiques du <span className="tabular-nums">{formatSiteDate(date)}</span>
        </p>
      ) : null}
      {page.items.length === 0 ? (
        <EmptyState
          description={date
            ? "Aucun membre n’a été archivé automatiquement ce jour-là."
            : "Les membres archivés automatiquement apparaîtront ici."}
          title="Aucun membre archivé automatiquement"
        />
      ) : (
        <ul className={recordListClass}>
          {page.items.map((item) => {
            const timeZone = organization.sites.find((site) => site.id.toLowerCase() === item.siteId.toLowerCase())?.timezone;
            return (
              <li className={`${recordRowClass} flex-wrap sm:flex-nowrap`} key={`${item.memberId}:${item.archivedAt}`}>
                <InitialsMark name={item.fullName} />
                <div className="min-w-0 flex-1">
                  <p className="min-w-0 break-words">
                    <span className="font-medium">{item.fullName}</span>{" "}
                    <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">{item.memberCode}</span>
                  </p>
                  <p className="mt-0.5 text-sm break-words text-muted-foreground">
                    {memberSiteName(organization, item.siteId)} ·{" "}
                    <span className="tabular-nums">Archivé le {archivedOn(item.archivedAt, timeZone)}</span>
                  </p>
                </div>
                <StatusPill label={item.stillArchived ? "Archivé" : "Réactivé depuis"} tone="neutral" />
                <RecordLink href={memberDetailHref(item.memberId, organizationId)} scroll={false}>Voir le membre</RecordLink>
              </li>
            );
          })}
        </ul>
      )}
      {next ? (
        <Pagination
          appearance="operational"
          label="Pages des archivages automatiques"
          next={next}
          nextLabel="Suite"
        />
      ) : null}
    </div>
  );
}
