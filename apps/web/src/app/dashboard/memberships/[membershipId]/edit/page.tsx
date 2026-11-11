import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceShell } from "../../../_components/workspace-shell";
import { MembershipFailure } from "../../_components/membership-state";
import { MembershipForm } from "../../_components/membership-form";
import { updateMembershipAction } from "../../actions";
import { canChangeMembershipPlan, canUpdateMembershipAtSite, membershipPlanOptions, validatePlan, validatePlanPage, validUuid, type Page, type Plan } from "../../contracts";
import { validateMembershipRead } from "../../validity";
import { MembershipValidityView } from "../../_components/membership-validity";
import { selectedOrganization, membershipRefusalMessage } from "../../workspace";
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
  if (!membershipResult.ok) {
    return <MembershipFailure failure={membershipResult.failure} message={await membershipRefusalMessage(membershipResult.failure, organizationId, "update")} />;
  }
  if (membershipResult.data.id.toLowerCase() !== membershipId.toLowerCase()) return <MembershipFailure failure="contract-error" />;
  const membership = membershipResult.data;
  const membershipsHref = `/dashboard/memberships?organization=${encodeURIComponent(membershipResult.organizationId)}`;
  const membershipHref = `/dashboard/memberships/${encodeURIComponent(membership.id)}?organization=${encodeURIComponent(membershipResult.organizationId)}`;
  const trail = [
    { label: "Memberships", href: membershipsHref },
    { label: "Membership details", href: membershipHref },
    { label: "Edit membership" },
  ];
  // The write capability is checked before the dependent plan choices are
  // fetched: a permission revoked after the list loaded lands here with a
  // read-only screen instead of a plan request the API would deny anyway, and
  // the update Server Action re-checks the live context again before writing.
  if (!canUpdateMembershipAtSite(membershipResult.organization, membership.siteId)) {
    return <WorkspaceShell activeKey="memberships" organization={membershipResult.organization} trail={trail}>
      <section aria-labelledby="edit-membership-state-heading" className="flex flex-col gap-3">
        <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">{DASHBOARD_EYEBROW}</p>
        <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="edit-membership-state-heading">Edit membership</h1>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Memberships at this organization or site are read-only.</p>
      </section>
      <Card className="max-w-2xl gap-4 rounded-2xl p-5">
        <ActionLink emphasis="secondary" href={membershipHref}>View membership</ActionLink>
      </Card>
    </WorkspaceShell>;
  }
  const plansQuery = new URLSearchParams({ limit: String(LIMIT), offset: "0", isActive: "true" });
  if (planQ) plansQuery.set("q", planQ);
  // The plan of an existing membership is fixed for a role that may not change
  // it: the API refuses a plan correction for such a caller, so the form
  // offers no plan choice and the page needs no plan list. The recorded plan is
  // read for its label only, and a role that may not read plans simply has no
  // label — it is never told it has no access to the organization.
  const agreementLocked = !canChangeMembershipPlan(membershipResult.organization);
  let plans: Plan[];
  let morePlans = false;
  if (agreementLocked) {
    const currentPlan = await requestCustomerApi({ path: `/membership-plans/${membership.planId}`, organizationId: membershipResult.organizationId, validateResponse: validatePlan });
    if (currentPlan.ok) {
      if (currentPlan.data.id.toLowerCase() !== membership.planId.toLowerCase() || currentPlan.data.organizationId.toLowerCase() !== membershipResult.organizationId) return <MembershipFailure failure="contract-error" />;
      plans = [currentPlan.data];
    } else {
      if (currentPlan.failure !== "forbidden") return <MembershipFailure failure={currentPlan.failure} />;
      plans = [];
    }
  } else {
    const plansResult = await requestCustomerApi<Page<Plan>>({ path: `/membership-plans?${plansQuery}`, organizationId: membershipResult.organizationId, validateResponse: (value) => validatePlanPage(value, { limit: LIMIT, offset: 0 }) });
    if (!plansResult.ok) return <MembershipFailure failure={plansResult.failure} />;
    morePlans = plansResult.data.hasMore;
    plans = plansResult.data.items;
    if (!plans.some((plan) => plan.id.toLowerCase() === membership.planId.toLowerCase())) {
      const currentPlan = await requestCustomerApi({ path: `/membership-plans/${membership.planId}`, organizationId: membershipResult.organizationId, validateResponse: validatePlan });
      if (!currentPlan.ok) return <MembershipFailure failure={currentPlan.failure} />;
      if (currentPlan.data.id.toLowerCase() !== membership.planId.toLowerCase() || currentPlan.data.organizationId.toLowerCase() !== membershipResult.organizationId) return <MembershipFailure failure="contract-error" />;
      plans = [currentPlan.data, ...plans];
    }
  }
  if (membership.organizationId.toLowerCase() !== membershipResult.organizationId || plans.some((plan) => plan.organizationId.toLowerCase() !== membershipResult.organizationId)) return <MembershipFailure failure="contract-error" />;
  plans = membershipPlanOptions(plans, membership.planId);
  return <WorkspaceShell activeKey="memberships" organization={membershipResult.organization} trail={trail}>
    <section aria-labelledby="edit-membership-heading" className="flex flex-col gap-3">
      <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">{DASHBOARD_EYEBROW}</p>
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="edit-membership-heading">Edit membership</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Member, site, and organization are fixed. Dates remain exact calendar dates, and plan duration does not change them.</p>
      {agreementLocked ? <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">This role can change the recorded status only. The plan and the dates of an existing membership are fixed for it, because the billing coverage behind them is not readable for this role.</p> : null}
    </section>
    <Card className="max-w-2xl gap-4 rounded-2xl p-5">
      <MembershipValidityView membership={membership} />
    </Card>
    <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
      <MembershipForm action={updateMembershipAction} organizationId={membershipResult.organizationId} membership={membership} agreementLocked={agreementLocked} plans={plans.map((plan) => ({ id: plan.id, name: plan.name, price: plan.price, currency: plan.currency, isActive: plan.isActive }))} />
    </Card>
    {agreementLocked ? null : <Card className="max-w-2xl rounded-2xl p-5">
      <form className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end" method="GET">
        <input name="organization" type="hidden" value={membershipResult.organizationId} />
        <label className="text-sm font-medium text-slate-200" htmlFor="planQ">Find another plan<input className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-base text-white focus:border-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 sm:text-sm" defaultValue={planQ} id="planQ" maxLength={100} name="planQ" /></label>
        <button className="inline-flex min-h-11 items-center justify-center rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950 transition-colors hover:bg-emerald-400 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" type="submit">Load plans</button>
      </form>
    </Card>}
    {morePlans ? <p className="text-sm text-muted-foreground">More than 100 plans match. Search to find additional plans.</p> : null}
    <div>
      <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-emerald-300 transition-colors hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" href={membershipHref}>Cancel</Link>
    </div>
  </WorkspaceShell>;
}
