import Link from "next/link";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { getMeContext } from "@/lib/api/me-context";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { MembershipFailure, MembershipShell } from "../_components/membership-state";
import { MembershipForm } from "../_components/membership-form";
import { PrefilledMembership } from "../_components/prefilled-membership";
import { createMembershipAction } from "../actions";
import { canCreateMembership, validateMemberPage, validatePlanPage } from "../contracts";
import { searchId, searchText, workspaceHref, type SearchValues } from "../navigation";
import { selectedOrganization } from "../workspace";

export const dynamic = "force-dynamic";
const LIMIT = 100;
const PATH = "/dashboard/memberships/new";

interface CreationFilters { memberId: string; siteId: string; memberQ: string; planQ: string }

function creationFilters(params: SearchValues): CreationFilters {
  const memberId = searchId(params.memberId);
  if (params.memberId !== undefined && !memberId) throw new Error("Missing member");
  return { memberId, siteId: searchId(params.siteId), memberQ: searchText(params.memberQ), planQ: searchText(params.planQ) };
}

export default async function NewMembershipPage({ searchParams }: { searchParams: Promise<SearchValues> }) {
  const params = await searchParams;
  const selected = await selectedOrganization(params.organization, PATH);
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  if (typeof organizationId !== "string") return <MembershipFailure failure="validation" />;
  let filters: CreationFilters;
  try { filters = creationFilters(params); }
  catch { return <MembershipFailure failure="validation" />; }
  if (filters.memberId) return <PrefilledMembership organizationId={organizationId.toLowerCase()} {...filters} />;
  return <StandardCreation organizationId={organizationId.toLowerCase()} filters={filters} />;
}

async function StandardCreation({ organizationId, filters }: { organizationId: string; filters: CreationFilters }) {
  // The capability is known from live context before any domain fetch, so an
  // unsupported write surface is refused without issuing a request the API
  // would deny. A custom role needs the live memberships.create grant plus the
  // read co-grants the API requires for the same operation.
  const context = await getMeContext();
  if (!context.ok) {
    return <MembershipFailure failure={context.reason === "unauthenticated" ? "unauthenticated" : context.reason === "forbidden" ? "forbidden" : "unavailable"} />;
  }
  const contextOrganization = context.context.organizations.find((item) => item.id.toLowerCase() === organizationId);
  if (!contextOrganization) return <MembershipFailure failure="forbidden" />;
  if (!canCreateMembership(contextOrganization)) {
    return <MembershipShell organizationId={organizationId} title="Create membership"><p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">{contextOrganization.status !== "active" ? `This organization is read-only while it is in the ${contextOrganization.status} state.` : contextOrganization.role === "custom" ? "This role does not include membership creation." : "No active authorized site is available for membership creation."}</p></MembershipShell>;
  }

  const membersQuery = new URLSearchParams({ limit: String(LIMIT), offset: "0", status: "active" });
  if (filters.siteId) membersQuery.set("siteId", filters.siteId);
  if (filters.memberQ) membersQuery.set("q", filters.memberQ);
  const plansQuery = new URLSearchParams({ limit: String(LIMIT), offset: "0", isActive: "true" });
  if (filters.planQ) plansQuery.set("q", filters.planQ);
  const request = createCustomerApiRequester();
  const [membersResult, plansResult] = await Promise.all([
    request({ path: `/members?${membersQuery}`, organizationId, validateResponse: (value) => validateMemberPage(value, { limit: LIMIT, offset: 0 }),
      authorizeOrganization: (organization) => !filters.siteId || organization.sites.some((site) => site.id.toLowerCase() === filters.siteId) }),
    request({ path: `/membership-plans?${plansQuery}`, organizationId, validateResponse: (value) => validatePlanPage(value, { limit: LIMIT, offset: 0 }) }),
  ]);
  if (!membersResult.ok) return <MembershipFailure failure={membersResult.failure} />;
  if (!plansResult.ok) return <MembershipFailure failure={plansResult.failure} />;
  const wrongMembers = membersResult.data.items.some((item) => item.organizationId.toLowerCase() !== organizationId || item.status !== "active");
  const wrongPlans = plansResult.data.items.some((item) => item.organizationId.toLowerCase() !== organizationId || !item.isActive);
  if (wrongMembers || wrongPlans || membersResult.organizationId !== plansResult.organizationId) return <MembershipFailure failure="contract-error" />;
  const organization = membersResult.organization;
  if (organization.status !== "active") return <MembershipShell organizationId={organizationId} title="Create membership"><p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">This organization is read-only while it is in the {organization.status} state.</p></MembershipShell>;
  const members = membersResult.data.items
    .filter((member) => member.siteId.toLowerCase() === filters.siteId)
    .map((member) => ({ id: member.id, name: `${member.firstName} ${member.lastName}` }));
  return <MembershipShell organizationId={organizationId} title="Create membership">
    <ChoiceFilters organization={organization} filters={filters} />
    <CreationForm organization={organization} siteId={filters.siteId} members={members} plans={plansResult.data.items} />
    <Link className="text-sm text-emerald-300 underline" href={workspaceHref("/dashboard/memberships", organizationId)}>Back to memberships</Link>
    {membersResult.data.hasMore || plansResult.data.hasMore ? <p className="text-sm text-slate-400">More than 100 records match. Refine the member or plan search to find additional choices.</p> : null}
  </MembershipShell>;
}

function ChoiceFilters({ organization, filters }: { organization: MeContextOrganization; filters: CreationFilters }) {
  return <form action={PATH} className="grid gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:grid-cols-3" method="GET">
    <input name="organization" type="hidden" value={organization.id} />
    <label className="text-sm text-slate-200" htmlFor="siteId">Site<select className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={filters.siteId} id="siteId" name="siteId"><option value="">Choose a site</option>{organization.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
    <label className="text-sm text-slate-200" htmlFor="memberQ">Find member<input className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={filters.memberQ} id="memberQ" maxLength={100} name="memberQ" /></label>
    <label className="text-sm text-slate-200" htmlFor="planQ">Find plan<input className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={filters.planQ} id="planQ" maxLength={100} name="planQ" /></label>
    <button className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950 sm:col-span-3" type="submit">Load choices</button>
  </form>;
}

function CreationForm({ organization, siteId, members, plans }: {
  organization: MeContextOrganization; siteId: string;
  members: Array<{ id: string; name: string }>;
  plans: Array<{ id: string; name: string; price: string; currency: string; isActive: boolean }>;
}) {
  const site = organization.sites.find((entry) => entry.id.toLowerCase() === siteId);
  if (!site) return <p className="text-sm text-slate-300">Choose an authorized site and load its members before creating a membership.</p>;
  return <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
    <p className="mb-5 text-sm text-slate-300">Choose the start and end dates for this membership.</p>
    {!members.length ? <p className="mb-4 text-sm text-slate-300">No matching active members. Use the member search above to find a record.</p> : null}
    {!plans.length ? <p className="mb-4 text-sm text-slate-300">No matching active plans. Use the plan search above to find a record.</p> : null}
    {members.length > 0 && plans.length > 0 ? <MembershipForm action={createMembershipAction} organizationId={organization.id} siteId={site.id} sites={organization.sites} members={members} plans={plans} /> : null}
  </section>;
}
