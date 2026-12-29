import { workspaceLinkClass } from "@/components/ui/link-styles";
import { NativeSelect } from "@/components/ui/select";
import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import Link from "next/link";
import { Suspense } from "react";
import { ActionLink } from "@/components/actions";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { Skeleton } from "@/components/ui/skeleton";
import { hasAppliedFilter } from "../_lib/applied-filters";
import { filterBarClass, ReadOnlyNotice } from "../_components/record-ui";
import { WorkspaceShell } from "../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { MembershipFailure } from "./_components/membership-state";
import { MembershipList, MembershipPagination } from "./_components/membership-list";
import { MemberFilter } from "./_components/member-filter";
import { canFilterBySite } from "../members/contracts";
import { canCreateMembership, canDisplayMembershipSite, canFilterMembershipsByMember, canReadMemberships, membershipFailureMessage, MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE } from "./contracts";
import { membershipStatusLabel } from "./status-label";
import { EFFECTIVE_MEMBERSHIP_STATUSES } from "./validity";
import { membershipRelationsPageValidator } from "./relations";
import { membershipFilters, MEMBERSHIP_PAGE_SIZE, type SearchValues } from "./navigation";
import { workspaceHref } from "../_lib/workspace-href";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";

export const dynamic = "force-dynamic";
const PATH = "/dashboard/memberships";

export default async function MembershipsPage({ searchParams }: { searchParams: Promise<SearchValues> }) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selected = await selectedOrganization(params.organization, PATH, request);
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  if (typeof organizationId !== "string") return <MembershipFailure failure="validation" />;
  const clearHref = hasAppliedFilter(params) ? workspaceHref(PATH, organizationId) : undefined;
  let filters: ReturnType<typeof membershipFilters>;
  try { filters = membershipFilters(params); }
  catch { return <MembershipFailure clearHref={clearHref} failure="validation" />; }
  const { siteId, memberId, status, offset } = filters;
  const query = new URLSearchParams({ limit: String(MEMBERSHIP_PAGE_SIZE), offset: String(offset), include: "relations" });
  if (siteId) query.set("siteId", siteId);
  if (memberId) query.set("memberId", memberId);
  if (status) query.set("effectiveStatus", status);
  const result = await request({
    path: `/memberships?${query}`, organizationId,
    validateResponse: membershipRelationsPageValidator(organizationId, { limit: MEMBERSHIP_PAGE_SIZE, ...filters }),
    // The list is a Membership read: a role without the memberships.read grant
    // is refused before the request leaves the browser, exactly as the API
    // would refuse it. The predicate itself is the one the rule is tested
    // with, so the page and its check cannot drift apart.
    authorizeOrganization: canReadMemberships,
  });
  if (!result.ok) {
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(organizationId, request, result);
      if (refused) {
        return <WorkspaceRefusal clearHref={clearHref} organization={refused.organization} workspace={refused.workspace} page="memberships" title="Abonnements indisponibles" message={membershipFailureMessage("forbidden", { organization: refused.organization, capability: "read", request: { memberFiltered: Boolean(filters.memberId) } })} />;
      }
    }
    return <MembershipFailure clearHref={clearHref} failure={result.failure} code={result.code} />;
  }
  const { organization, data } = result;
  if (organization.role !== "owner" && data.items.some((item) => !canDisplayMembershipSite(organization, item.siteId))) {
    return <MembershipFailure failure="contract-error" />;
  }
  // A custom role's Membership writes need their own grants (GYM-92), so the
  // control is offered only with the live create capability.
  const canWrite = canCreateMembership(organization);
  const canFilterByMember = canFilterMembershipsByMember(organization);
  return <WorkspaceShell organization={organization} workspace={result.workspace}>
    <PageHeader
      actions={canWrite ? <ActionLink emphasis="primary" href={workspaceHref(`${PATH}/new`, organizationId)} scroll={false}>Créer un abonnement</ActionLink> : null}
      description="Recherchez un membre et consultez ses abonnements, ses formules et ses dates."
      headingId="memberships-heading"
      title="Abonnements"
    />
    <LiveFilterForm key={organizationId} className={filterBarClass}>
      <Suspense fallback={<div aria-busy="true" className="min-w-60 flex-[2] self-start"><p className="sr-only" role="status">Chargement de la recherche de membres</p><Skeleton className="mt-6.5 h-11 w-full rounded-lg" /></div>}>
        {canFilterByMember ? <MemberFilter organizationId={organizationId} filters={filters} request={request} /> :
          <p className="min-w-60 flex-[2] text-sm text-muted-foreground">{MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE}</p>}
      </Suspense>
      <ListFilters organization={organization} filters={filters} clearHref={clearHref} />
    </LiveFilterForm>
    {organization.status !== "active" ? <ReadOnlyNotice>Les abonnements ne peuvent pas être modifiés tant que cette salle n’est pas active.</ReadOnlyNotice> : null}
    {data.items.length ? <MembershipList items={data.items} organizationId={organizationId} /> :
      <EmptyState description="Les abonnements autorisés apparaîtront ici." title={status || siteId || memberId ? "Aucun abonnement ne correspond" : "Aucun abonnement pour le moment"} />}
    <MembershipPagination count={data.items.length} hasMore={data.hasMore} limit={MEMBERSHIP_PAGE_SIZE} offset={offset}
      href={(nextOffset) => workspaceHref(PATH, organizationId, { ...filters, offset: nextOffset })} />
  </WorkspaceShell>;
}
function ListFilters({ organization, filters, clearHref }: { organization: MeContextOrganization; filters: ReturnType<typeof membershipFilters>; clearHref?: string }) {
  return <>
    <input name="organization" type="hidden" value={organization.id} />
    <input name="memberId" type="hidden" value={filters.memberId} />
    {canFilterBySite(organization) ? (
      <label className="min-w-36 flex-1 text-sm font-medium text-foreground sm:max-w-56" htmlFor="siteId">Site
        <NativeSelect className="mt-1.5 block" defaultValue={filters.siteId} id="siteId" name="siteId">
          <option value="">Tous les sites autorisés</option>
          {organization.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
        </NativeSelect>
      </label>
    ) : (
      <p className="w-full text-sm text-muted-foreground sm:w-auto">Aucun choix de site n’est disponible. Les fiches autorisées restent visibles.</p>
    )}
    <label className="min-w-36 flex-1 text-sm font-medium text-foreground sm:max-w-56" htmlFor="status">Statut actuel
      <NativeSelect className="mt-1.5 block" defaultValue={filters.status} id="status" name="status">
        <option value="">Tous les statuts</option>
        {EFFECTIVE_MEMBERSHIP_STATUSES.map((value) => <option key={value} value={value}>{membershipStatusLabel(value)}</option>)}
      </NativeSelect>
    </label>
    {clearHref ? <div className="basis-full"><Link data-clear-filters className={workspaceLinkClass} href={clearHref} prefetch={false}>Réinitialiser</Link></div> : null}
  </>;
}
