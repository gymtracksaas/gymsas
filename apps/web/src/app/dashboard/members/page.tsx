import { PRIMARY_ACTION_CLASS, SECONDARY_ACTION_CLASS } from "@/components/actions";
import { Pagination } from "@/components/pagination";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import { NativeSelect } from "@/components/ui/select";
import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatusPill } from "@/components/status";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { memberReference } from "@/lib/member-code";
import { createMemberAction } from "./actions";
import { AddMemberDialog } from "./_components/add-member-dialog";
import { MemberForm } from "./_components/member-form";
import { MemberFailure } from "./_components/member-state";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { canReadMembers, pageRefusalMessage } from "../_lib/page-access";
import { hasAppliedFilter } from "../_lib/applied-filters";
import { filterBarClass, InitialsMark, recordInnerLinkClass, RecordLink, recordListClass, recordRowClass } from "../_components/record-ui";
import { InsuranceReminder } from "./_components/insurance-reminder";
import { insuranceStatusText } from "./insurance-contracts";
import { MemberPaymentActions } from "./_components/member-membership-summary";
import { CoverageSelectionBar, CoverageSelectionButton, CoverageSelectionProvider, CoverageSelectMember } from "./_components/coverage-selection";
import type { CoverageBatchFilter } from "./coverage-batch";
import { MembersWorkspace } from "./_components/members-workspace";
import { canRegisterWithoutCollect } from "../deadlines/contracts";
import { canCreateMembership } from "../memberships/contracts";
import { CodeButton } from "../deadlines/checkout-triggers";
import { membershipDateText, membershipPaymentText } from "../_lib/membership-payment";
import { workspaceHref } from "../_lib/workspace-href";
import { checkoutCapabilities } from "../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../deadlines/checkout-workspace";
import { canAssignCoverageBatch, canCreateMember, canFilterBySite, canReadMembershipSummary, memberDetailHref, memberFullName, memberListHref, memberPageResponseValidator, memberSiteName, validUuid, type MemberListFilters, type MemberPage } from "./contracts";
import { autoArchiveHref } from "./auto-archive/contracts";
import { archivedOn } from "./member-archive";
import { REGISTER_COLLECT_LABEL } from "./register-contract";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";

export const dynamic = "force-dynamic";
const LIMIT = 25;
const MAX_OFFSET = 100_000;

interface SearchParams extends MemberListFilters {
  afterId?: string | string[];
  organization?: string | string[];
}

export default async function MembersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, "/dashboard/members", request);
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string" || !validUuid(selection.organizationId)) return <MemberFailure failure="validation" />;

  const clearHref = hasAppliedFilter(params) ? memberListHref(selection.organizationId) : undefined;
  const q = typeof params.q === "string" ? params.q.trim() : "";
  const siteId = typeof params.siteId === "string" ? params.siteId : "";
  const status = typeof params.status === "string" ? params.status : "";
  const coverage = typeof params.coverage === "string" ? params.coverage : "";
  const insurance = typeof params.insurance === "string" ? params.insurance : "";
  const offsetRaw = typeof params.offset === "string" ? params.offset : "0";
  const offset = /^\d+$/.test(offsetRaw) ? Number(offsetRaw) : -1;
  if ((params.q !== undefined && typeof params.q !== "string") || (params.siteId !== undefined && typeof params.siteId !== "string") ||
      (params.status !== undefined && typeof params.status !== "string") || (params.coverage !== undefined && typeof params.coverage !== "string") ||
      (params.offset !== undefined && typeof params.offset !== "string") ||
      (params.insurance !== undefined && typeof params.insurance !== "string") || (insurance !== "" && insurance !== "due") ||
      q.length > 100 || (siteId && !validUuid(siteId)) || (status && status !== "active" && status !== "inactive" && status !== "archived") ||
      (coverage && coverage !== "none") ||
      (params.afterId !== undefined && (typeof params.afterId !== "string" || !validUuid(params.afterId))) ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    return <MemberFailure clearHref={clearHref} failure="validation" />;
  }

  const query = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
  if (params.afterId) query.set("afterId", params.afterId);
  if (q) query.set("q", q);
  if (siteId) query.set("siteId", siteId.toLowerCase());
  if (status === "archived") query.set("archived", "true");
  else if (status) query.set("status", status);
  if (coverage === "none") query.set("coverage", "none");
  if (insurance === "due") query.set("insurance", "due");
  const selectedId = selection.organizationId.toLowerCase();
  query.set("include", "membership-summary");
  const result = await request<MemberPage>({
    path: `/members?${query}`,
    organizationId: selectedId,
    validateResponse: memberPageResponseValidator(selectedId, LIMIT, offset),
    authorizeOrganization: canReadMembers,
  });
  if (!result.ok) {
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(selectedId, request, result);
      if (refused) {
        return <WorkspaceRefusal clearHref={clearHref} organization={refused.organization} workspace={refused.workspace} page="members" title="Membres indisponibles" message={pageRefusalMessage("members", refused.organization)} />;
      }
    }
    return <MemberFailure clearHref={clearHref} failure={result.failure} />;
  }
  const organization = result.organization;
  const organizationId = organization.id;

  const readOnly = organization.status !== "active";
  const sites = organization.sites;
  // Presentation only: a custom role sees Add member only with the live
  // members.create grant; the API enforces it again on dispatch.
  const canCreate = canCreateMember(organization);
  const registerHref = canRegisterWithoutCollect(organization)
    ? `/dashboard/members/register?organization=${encodeURIComponent(organizationId)}`
    : null;
  const importHref = organization.role === "owner" && !readOnly
    ? `/dashboard/members/import?organization=${encodeURIComponent(organizationId)}`
    : null;
  const filters = { q: q || undefined, siteId: siteId || undefined, status: status || undefined, coverage: coverage || undefined, insurance: insurance || undefined };
  const canReadSummary = canReadMembershipSummary(organization);
  const canOfferSelection = canAssignCoverageBatch(organization) && status !== "archived" && insurance !== "due";
  const coverageFilter: CoverageBatchFilter = {};
  if (q) coverageFilter.q = q;
  if (siteId) coverageFilter.siteId = siteId.toLowerCase();
  if (status === "active" || status === "inactive") coverageFilter.status = status;
  if (coverage === "none") coverageFilter.coverage = "none";
  return (
    <MembersWorkspace organization={organization} workspace={result.workspace}>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization)}>
      <CoverageSelectionProvider key={organizationId} filter={coverageFilter} offerSelection={canOfferSelection} organizationId={organizationId}>
      <PageHeader
        actions={
          <>
            <CoverageSelectionButton />
            <CodeButton />
            {result.data.autoArchive === true ? (
              <Link className={SECONDARY_ACTION_CLASS} href={autoArchiveHref(organizationId)} prefetch={false}>
                Archivage automatique
              </Link>
            ) : null}
            {importHref ? (
              <Link className={SECONDARY_ACTION_CLASS} href={importHref} prefetch={false}>
                Importer
              </Link>
            ) : null}
            {registerHref ? (
              <Link aria-haspopup="dialog" scroll={false} className={PRIMARY_ACTION_CLASS} href={registerHref} prefetch={false}>
                {REGISTER_COLLECT_LABEL}
              </Link>
            ) : null}
            {canCreate ? (
              <AddMemberDialog secondary={Boolean(registerHref)} organizationName={organization.name}>
                <MemberForm
                  action={createMemberAction}
                  organizationId={organizationId}
                  isOwner={organization.role === "owner"}
                  sites={sites.map(({ id, name }) => ({ id, name }))}
                />
              </AddMemberDialog>
            ) : null}
          </>
        }
        description={
          readOnly
            ? "Cette salle est en lecture seule. Vous pouvez toujours voir les membres que votre accès actuel autorise."
            : "Recherchez et gérez les membres de la salle sélectionnée."
        }
        headingId="members-heading"
        title="Membres"
      />

      {!readOnly && sites.length === 0 ? (
        <p className="rounded-xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground">
          Aucun site n’est accessible pour créer un membre. Vous pouvez toujours voir les membres existants que votre accès autorise.
        </p>
      ) : null}

      <section aria-labelledby="member-filters-heading">
        <h2 className="sr-only" id="member-filters-heading">
          Filtrer les membres
        </h2>
        <LiveFilterForm
          key={organizationId}
          aria-labelledby="member-filters-heading"
          className={filterBarClass}
        >
          <input name="organization" type="hidden" value={organizationId} />
          <div className="flex w-full flex-col gap-1.5 sm:w-auto sm:min-w-72 sm:flex-[2]">
            <Label htmlFor="member-search">Rechercher des membres</Label>
            <Input
              className="h-11 rounded-lg border-border bg-background px-3 dark:bg-background"
              defaultValue={q}
              id="member-search"
              maxLength={100}
              name="q"
              placeholder="Nom, téléphone ou code"
            />
          </div>
          {canFilterBySite(organization) ? (
            <div className="flex min-w-36 flex-1 flex-col gap-1.5">
              <Label htmlFor="member-site">Site</Label>
              <NativeSelect defaultValue={siteId} id="member-site" name="siteId">
                <option value="">Tous les sites autorisés</option>
                {sites.map((site) => (
                  <option key={site.id} value={site.id}>
                    {site.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : (
            <p className="flex min-w-36 flex-1 flex-col gap-1.5 text-sm">
              <span className="font-medium">Site</span>
              <span className="leading-relaxed text-muted-foreground">Aucun choix de site n’est disponible. Les fiches autorisées restent visibles.</span>
            </p>
          )}
          <div className="flex min-w-36 flex-1 flex-col gap-1.5">
            <Label htmlFor="member-status">Statut</Label>
            <NativeSelect defaultValue={status} id="member-status" name="status">
              <option value="">Tous les statuts</option>
              <option value="active">Actif</option>
              <option value="inactive">Inactif</option>
              <option value="archived">Archivés</option>
            </NativeSelect>
          </div>
          {canReadSummary ? (
            <div className="flex min-w-36 flex-1 flex-col gap-1.5">
              <Label htmlFor="member-coverage">Abonnement</Label>
              <NativeSelect defaultValue={coverage} id="member-coverage" name="coverage">
                <option value="">Tous</option>
                <option value="none">Sans abonnement</option>
              </NativeSelect>
            </div>
          ) : null}
          {insurance === "due" || result.data.insuranceEnabled ? <div className="flex min-w-36 flex-1 flex-col gap-1.5">
            <Label htmlFor="member-insurance">Assurance</Label>
            <NativeSelect defaultValue={insurance} id="member-insurance" name="insurance">
              <option value="">Tous</option>
              <option value="due">À renouveler / non payée</option>
            </NativeSelect>
          </div> : null}
          {clearHref ? (
            <div className="basis-full">
              <Link data-clear-filters className={workspaceLinkClass} href={clearHref} prefetch={false}>
                Réinitialiser
              </Link>
            </div>
          ) : null}
        </LiveFilterForm>
      </section>

      <MemberRows page={result.data} organization={organization} canCreate={canCreate} filters={filters} offset={offset} />
      <CoverageSelectionBar />
      </CoverageSelectionProvider>
      </CheckoutWorkspace>
    </MembersWorkspace>
  );
}

function MemberRows({ page, organization, canCreate, filters, offset }: { page: MemberPage; organization: MeContextOrganization; canCreate: boolean; filters: MemberListFilters; offset: number }) {
  const organizationId = organization.id;
  const last = page.items.at(-1);
  const next = last && page.hasMore && offset <= MAX_OFFSET - LIMIT
    ? `${memberListHref(organizationId, { ...filters, offset: String(offset + LIMIT) })}&afterId=${encodeURIComponent(last.id)}`
    : null;
  const previous = offset > 0 ? memberListHref(organizationId, { ...filters, offset: String(Math.max(0, offset - LIMIT)) }) : null;
  const profileFilters = { ...filters, offset: offset > 0 ? String(offset) : undefined };

  return <>
    {page.items.length === 0 ? (
      <EmptyState
        description={
          filters.q || filters.siteId || filters.status || filters.coverage || filters.insurance
            ? "Modifiez ou réinitialisez les filtres pour voir d’autres membres."
            : canCreate
              ? "Créez un membre pour commencer."
              : "Les fiches autorisées apparaîtront ici."
        }
        title={filters.q || filters.siteId || filters.status || filters.coverage || filters.insurance ? "Aucun membre ne correspond" : "Aucun membre pour le moment"}
      />
    ) : (
      <ul className={recordListClass}>
        {page.items.map((member) => (
          <li className={recordRowClass} key={member.id}>
            {member.archivedAt ? null : <CoverageSelectMember memberId={member.id} name={memberFullName(member)} />}
            <InitialsMark name={memberFullName(member)} />
            <div className="min-w-0 flex-1">
              <div className="lg:flex lg:items-center lg:gap-6">
                <p className="min-w-0 break-words lg:flex-1">
                  <span className="font-medium">
                    {memberFullName(member)}
                  </span>
                  {memberReference(member) ? (
                    <>
                      {" "}
                      <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">{memberReference(member)}</span>
                    </>
                  ) : null}
                </p>
                <p className="mt-0.5 min-w-0 text-sm break-words text-muted-foreground tabular-nums lg:mt-0 lg:flex-1">
                  {member.phone ?? "Sans téléphone"} · {memberSiteName(organization, member.siteId)}
                </p>
              </div>
              {filters.insurance === "due" && member.insuranceSummary ? <div className="mt-2 space-y-2">
                <StatusPill label={insuranceStatusText(member.insuranceSummary)} tone="caution" />
                <InsuranceReminder
                  organizationId={organizationId}
                  memberId={member.id}
                  siteId={member.siteId}
                  name={memberFullName(member)}
                  phone={member.phone}
                  summary={member.insuranceSummary}
                />
              </div> : null}
              <MemberSummaryFacts
                canCreateMembership={canCreateMembership(organization) && member.status === "active" && !member.archivedAt}
                member={member}
                organizationId={organizationId}
                siteName={memberSiteName(organization, member.siteId)}
              />
            </div>
            {member.archivedAt ? (
              <StatusPill
                label={`Archivé le ${archivedOn(member.archivedAt, organization.sites.find(({ id }) => id.toLowerCase() === member.siteId.toLowerCase())?.timezone)}`}
                tone="neutral"
              />
            ) : (
              <StatusPill
                label={member.status === "active" ? "Actif" : "Inactif"}
                tone={member.status === "active" ? "positive" : "neutral"}
              />
            )}
            <RecordLink href={memberDetailHref(member.id, organizationId, profileFilters)} scroll={false}>Voir le membre</RecordLink>
          </li>
        ))}
      </ul>
    )}

    <Pagination label="Pages des membres" previous={previous} next={next}>
      Résultats {offset + (page.items.length ? 1 : 0)}–{offset + page.items.length}
    </Pagination>
  </>;
}

function MemberSummaryFacts({ canCreateMembership, member, organizationId, siteName }: {
  canCreateMembership: boolean;
  member: MemberPage["items"][number];
  organizationId: string;
  siteName: string;
}) {
  const summary = member.membershipSummary;
  if (summary === undefined) return null;
  return <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
    {summary === null ? <>
      <p>Sans abonnement</p>
      {canCreateMembership ? <Link className={recordInnerLinkClass} href={workspaceHref("/dashboard/memberships/new", organizationId, { memberId: member.id })} scroll={false} prefetch={false}>Ajouter un abonnement</Link> : null}
    </> : <>
      <p className="font-medium">{membershipPaymentText(summary)}</p>
      <p className="text-muted-foreground tabular-nums">{membershipDateText(summary)}</p>
      <div className="relative z-10"><MemberPaymentActions member={member} siteName={siteName} summary={summary} /></div>
    </>}
  </div>;
}
