import Link from "next/link";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { MembershipFailure, MembershipShell } from "../../_components/membership-state";
import { MembershipForm } from "../../_components/membership-form";
import { updateMembershipAction } from "../../actions";
import { canUpdateMembershipAtSite, membershipPlanOptions, validatePlan, validatePlanPage, validUuid, type Page, type Plan } from "../../contracts";
import { validateMembershipRead } from "../../validity";
import { MembershipValidityView } from "../../_components/membership-validity";
import { selectedOrganization } from "../../workspace";
import { searchText } from "../../navigation";

export const dynamic = "force-dynamic";
const LIMIT = 100;

export default async function EditMembershipPage({ params, searchParams }: { params: Promise<{ membershipId: string }>; searchParams: Promise<{ organization?: string | string[]; planQ?: string | string[] }> }) {
  const [{ membershipId }, query] = await Promise.all([params, searchParams]);
  const selected = await selectedOrganization(query.organization, `/dashboard/memberships/${encodeURIComponent(membershipId)}/edit`);
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  let planQ: string;
  try { planQ = searchText(query.planQ); }
  catch { return <MembershipFailure failure="validation" />; }
  if (typeof organizationId !== "string" || !validUuid(organizationId) || !validUuid(membershipId)) return <MembershipFailure failure="validation" />;

  const requestCustomerApi = createCustomerApiRequester();
  const membershipResult = await requestCustomerApi({ path: `/memberships/${membershipId}`, organizationId, validateResponse: validateMembershipRead });
  if (!membershipResult.ok) return <MembershipFailure failure={membershipResult.failure} />;
  if (membershipResult.data.id.toLowerCase() !== membershipId.toLowerCase()) return <MembershipFailure failure="contract-error" />;
  const membership = membershipResult.data;
  // The write capability is checked before the dependent plan choices are
  // fetched: a permission revoked after the list loaded lands here with a
  // read-only screen instead of a plan request the API would deny anyway, and
  // the update Server Action re-checks the live context again before writing.
  if (!canUpdateMembershipAtSite(membershipResult.organization, membership.siteId)) {
    return <MembershipShell organizationId={membershipResult.organizationId} title="Edit membership"><p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">Memberships at this organization or site are read-only.</p></MembershipShell>;
  }
  const plansQuery = new URLSearchParams({ limit: String(LIMIT), offset: "0", isActive: "true" });
  if (planQ) plansQuery.set("q", planQ);
  const plansResult = await requestCustomerApi<Page<Plan>>({ path: `/membership-plans?${plansQuery}`, organizationId: membershipResult.organizationId, validateResponse: (value) => validatePlanPage(value, { limit: LIMIT, offset: 0 }) });
  if (!plansResult.ok) return <MembershipFailure failure={plansResult.failure} />;
  let plans = plansResult.data.items;
  if (!plans.some((plan) => plan.id.toLowerCase() === membership.planId.toLowerCase())) {
    const currentPlan = await requestCustomerApi({ path: `/membership-plans/${membership.planId}`, organizationId: membershipResult.organizationId, validateResponse: validatePlan });
    if (!currentPlan.ok) return <MembershipFailure failure={currentPlan.failure} />;
    if (currentPlan.data.id.toLowerCase() !== membership.planId.toLowerCase() || currentPlan.data.organizationId.toLowerCase() !== membershipResult.organizationId) return <MembershipFailure failure="contract-error" />;
    plans = [currentPlan.data, ...plans];
  }
  if (membership.organizationId.toLowerCase() !== membershipResult.organizationId || plans.some((plan) => plan.organizationId.toLowerCase() !== membershipResult.organizationId)) return <MembershipFailure failure="contract-error" />;
  plans = membershipPlanOptions(plans, membership.planId);
  // A custom role may not correct an existing membership agreement: the API
  // refuses a plan or date change for a role that cannot observe the
  // membership's billing coverage. The form therefore offers the recorded
  // status only.
  const agreementLocked = membershipResult.organization.role === "custom";
  return <MembershipShell organizationId={membershipResult.organizationId} title="Edit membership">
    <MembershipValidityView membership={membership} />
    <p className="text-sm text-slate-300">Member, site, and organization are fixed. Dates remain exact calendar dates, and plan duration does not change them.</p>
    {agreementLocked ? <p className="text-sm text-slate-300">This role can change the recorded status only. The plan and the dates of an existing membership are fixed for it, because the billing coverage behind them is not readable for this role.</p> : null}
    <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
      <MembershipForm action={updateMembershipAction} organizationId={membershipResult.organizationId} membership={membership} agreementLocked={agreementLocked} plans={plans.map((plan) => ({ id: plan.id, name: plan.name, price: plan.price, currency: plan.currency, isActive: plan.isActive }))} />
    </section>
    <form className="grid gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:grid-cols-[1fr_auto]" method="GET">
      <input name="organization" type="hidden" value={membershipResult.organizationId} />
      <label className="text-sm text-slate-200" htmlFor="planQ">Find another plan<input className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={planQ} id="planQ" maxLength={100} name="planQ" /></label>
      <button className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950" type="submit">Load plans</button>
    </form>
    {plansResult.data.hasMore ? <p className="text-sm text-slate-400">More than 100 plans match. Search to find additional plans.</p> : null}
    <Link className="text-sm text-emerald-300 underline" href={`/dashboard/memberships/${encodeURIComponent(membership.id)}?organization=${encodeURIComponent(membershipResult.organizationId)}`}>Cancel</Link>
  </MembershipShell>;
}
