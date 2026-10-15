import Link from "next/link";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { MembershipFailure, MembershipShell } from "../_components/membership-state";
import { MembershipForm } from "../_components/membership-form";
import { createMembershipAction } from "../actions";
import { validateMemberPage, validatePlanPage, validUuid, type Page, type Member, type Plan } from "../contracts";
import { selectedOrganization } from "../workspace";

export const dynamic = "force-dynamic";
const LIMIT = 100;

export default async function NewMembershipPage({ searchParams }: { searchParams: Promise<{ organization?: string | string[]; siteId?: string | string[]; memberQ?: string | string[]; planQ?: string | string[] }> }) {
  const params = await searchParams;
  const selected = await selectedOrganization(params.organization, "/dashboard/memberships/new");
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  const siteId = typeof params.siteId === "string" ? params.siteId : "";
  const memberQ = typeof params.memberQ === "string" ? params.memberQ.trim() : "";
  const planQ = typeof params.planQ === "string" ? params.planQ.trim() : "";
  if (typeof organizationId !== "string" || !validUuid(organizationId) ||
      (params.siteId !== undefined && typeof params.siteId !== "string") ||
      (params.memberQ !== undefined && typeof params.memberQ !== "string") ||
      (params.planQ !== undefined && typeof params.planQ !== "string") || memberQ.length > 100 || planQ.length > 100 ||
      (siteId && !validUuid(siteId))) return <MembershipFailure failure="validation" />;

  const membersQuery = new URLSearchParams({ limit: String(LIMIT), offset: "0", status: "active" });
  if (siteId) membersQuery.set("siteId", siteId.toLowerCase());
  if (memberQ) membersQuery.set("q", memberQ);
  const plansQuery = new URLSearchParams({ limit: String(LIMIT), offset: "0", isActive: "true" });
  if (planQ) plansQuery.set("q", planQ);
  const requestCustomerApi = createCustomerApiRequester();
  const [membersResult, plansResult] = await Promise.all([
    requestCustomerApi<Page<Member>>({ path: `/members?${membersQuery}`, organizationId, validateResponse: (value) => validateMemberPage(value, { limit: LIMIT, offset: 0 }), ...(siteId ? { authorizeOrganization: (organization) => organization.sites.some((site) => site.id.toLowerCase() === siteId.toLowerCase()) } : {}) }),
    requestCustomerApi<Page<Plan>>({ path: `/membership-plans?${plansQuery}`, organizationId, validateResponse: (value) => validatePlanPage(value, { limit: LIMIT, offset: 0 }) }),
  ]);
  if (!membersResult.ok) return <MembershipFailure failure={membersResult.failure} />;
  if (!plansResult.ok) return <MembershipFailure failure={plansResult.failure} />;
  if (membersResult.organizationId !== plansResult.organizationId || membersResult.data.items.some((item) => item.organizationId.toLowerCase() !== organizationId.toLowerCase() || item.status !== "active") || plansResult.data.items.some((item) => item.organizationId.toLowerCase() !== organizationId.toLowerCase() || !item.isActive)) return <MembershipFailure failure="contract-error" />;
  const organization = membersResult.organization;
  const sites = organization.sites;
  if (organization.status !== "active") return <MembershipShell organizationId={organizationId} title="Create membership"><p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">This organization is read-only while it is in the {organization.status} state.</p></MembershipShell>;
  const selectedSite = sites.find((site) => site.id.toLowerCase() === siteId.toLowerCase());
  const members = membersResult.data.items.filter((member) => !siteId || member.siteId.toLowerCase() === siteId.toLowerCase()).map((member) => ({ id: member.id, name: `${member.firstName} ${member.lastName}` }));
  const plans = plansResult.data.items.map((plan) => ({ id: plan.id, name: plan.name, price: plan.price, currency: plan.currency, isActive: plan.isActive }));
  return <MembershipShell organizationId={organizationId} title="Create membership">
    {!sites.length ? <p className="rounded-lg border border-slate-800 bg-slate-900 p-4 text-sm text-slate-300">No active site access is available for membership creation.</p> : null}
    <form action="/dashboard/memberships/new" className="grid gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:grid-cols-3" method="GET">
      <input name="organization" type="hidden" value={organizationId} />
      <label className="text-sm text-slate-200" htmlFor="siteId">Site<select className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={siteId} id="siteId" name="siteId"><option value="">Choose a site</option>{sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
      <label className="text-sm text-slate-200" htmlFor="memberQ">Find member<input className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={memberQ} id="memberQ" maxLength={100} name="memberQ" /></label>
      <label className="text-sm text-slate-200" htmlFor="planQ">Find plan<input className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={planQ} id="planQ" maxLength={100} name="planQ" /></label>
      <button className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950 sm:col-span-3" type="submit">Load choices</button>
    </form>
    {!selectedSite ? <p className="text-sm text-slate-300">Choose an authorized site and load its members before creating a membership.</p> : <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
      <p className="mb-5 text-sm text-slate-300">Dates stay as calendar dates. Choose the dates explicitly; plan duration does not calculate them.</p>
      {!members.length ? <p className="mb-4 text-sm text-slate-300">No matching active members. Use the member search above to find a record.</p> : null}
      {!plans.length ? <p className="mb-4 text-sm text-slate-300">No matching active plans. Use the plan search above to find a record.</p> : null}
      {members.length && plans.length ? <MembershipForm action={createMembershipAction} organizationId={organizationId} siteId={selectedSite.id} sites={sites} members={members} plans={plans} /> : null}
    </section>}
    <Link className="text-sm text-emerald-300 underline" href={`/dashboard/memberships?organization=${encodeURIComponent(organizationId)}`}>Back to memberships</Link>
    {membersResult.data.hasMore || plansResult.data.hasMore ? <p className="text-sm text-slate-400">More than 100 records match. Refine the member or plan search to find additional choices.</p> : null}
  </MembershipShell>;
}
