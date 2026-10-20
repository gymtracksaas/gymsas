import Link from "next/link";
import { ActionLink } from "@/components/actions";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { MembershipFailure, MembershipShell } from "../_components/membership-state";
import { canUpdateMembershipAtSite, membershipRelationsMatch, validateMember, validatePlan, validUuid } from "../contracts";
import { validateMembershipRead } from "../validity";
import { MembershipValidityView } from "../_components/membership-validity";
import { selectedOrganization, membershipRefusalMessage } from "../workspace";
import { workspaceHref } from "../navigation";
import { MEMBERSHIP_LINK } from "../_components/membership-list";

export const dynamic = "force-dynamic";

export default async function MembershipDetailPage({ params, searchParams }: { params: Promise<{ membershipId: string }>; searchParams: Promise<{ organization?: string | string[] }> }) {
  const [{ membershipId }, query] = await Promise.all([params, searchParams]);
  const selected = await selectedOrganization(query.organization, `/dashboard/memberships/${encodeURIComponent(membershipId)}`);
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  if (typeof organizationId !== "string" || !validUuid(organizationId) || !validUuid(membershipId)) return <MembershipFailure failure="validation" />;
  const requestCustomerApi = createCustomerApiRequester();
  const membershipResult = await requestCustomerApi({ path: `/memberships/${membershipId}`, organizationId, validateResponse: validateMembershipRead });
  if (!membershipResult.ok) {
    return <MembershipFailure failure={membershipResult.failure} message={await membershipRefusalMessage(membershipResult.failure, organizationId, "read")} />;
  }
  if (membershipResult.data.id.toLowerCase() !== membershipId.toLowerCase()) return <MembershipFailure failure="contract-error" />;
  const membership = membershipResult.data;
  const [memberResult, planResult] = await Promise.all([
    requestCustomerApi({ path: `/members/${membership.memberId}`, organizationId: membershipResult.organizationId, validateResponse: validateMember }),
    requestCustomerApi({ path: `/membership-plans/${membership.planId}`, organizationId: membershipResult.organizationId, validateResponse: validatePlan }),
  ]);
  // The Member and the Plan are dependent relations of the membership. A role
  // without the matching read grant is denied those reads: the relation is
  // then unavailable, exactly like the list projection, and the membership
  // itself stays readable. Any other failure (an absent relation, an outage, a
  // malformed answer) still fails the page: an outage must never look like a
  // missing relation, and a missing relation keeps the page's "unavailable"
  // wording.
  if (!memberResult.ok && memberResult.failure !== "forbidden") return <MembershipFailure failure={memberResult.failure} />;
  if (!planResult.ok && planResult.failure !== "forbidden") return <MembershipFailure failure={planResult.failure} />;
  // A denied relation is not a missing one: the row may well exist, this role
  // may not read it. The page says so instead of pretending it is gone.
  const memberDenied = !memberResult.ok && memberResult.failure === "forbidden";
  const planDenied = !planResult.ok && planResult.failure === "forbidden";
  if (memberResult.ok && planResult.ok && !membershipRelationsMatch(membership, memberResult.data, planResult.data, membershipResult.organizationId)) return <MembershipFailure failure="contract-error" />;
  if (memberResult.ok && memberResult.data.organizationId.toLowerCase() !== membershipResult.organizationId.toLowerCase()) return <MembershipFailure failure="contract-error" />;
  if (planResult.ok && planResult.data.organizationId.toLowerCase() !== membershipResult.organizationId.toLowerCase()) return <MembershipFailure failure="contract-error" />;
  const site = membershipResult.organization.sites.find((item) => item.id.toLowerCase() === membership.siteId.toLowerCase());
  const canWrite = canUpdateMembershipAtSite(membershipResult.organization, membership.siteId);
  return <MembershipShell organizationId={membershipResult.organizationId} title="Membership details">
    {membershipResult.organization.status !== "active" ? <p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">This organization is read-only. Historical memberships remain visible where your access permits.</p> : null}
    <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7"><dl className="grid gap-5 sm:grid-cols-2">
      <Detail label="Member">{memberResult.ok ? <Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/members/${membership.memberId}`, membershipResult.organizationId)}>{memberResult.data.firstName} {memberResult.data.lastName}</Link> : <span className="text-slate-400">{memberDenied ? "Member not permitted for your role" : "Member unavailable"}</span>}</Detail>
      <Detail label="Plan">{planResult.ok ? <><Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/plans/${membership.planId}`, membershipResult.organizationId)}>{planResult.data.name}</Link> · {planResult.data.price} {planResult.data.currency}</> : <span className="text-slate-400">{planDenied ? "Plan not permitted for your role" : "Plan unavailable"}</span>}</Detail>
      <Detail label="Site">{site?.name ?? "Authorized site"}</Detail>
      <Detail label="Current status"><MembershipValidityView membership={membership} /></Detail>
      <Detail label="Start date">{membership.startDate}</Detail><Detail label="End date">{membership.endDate}</Detail>
      <Detail label="Duration">{planResult.ok ? <>{planResult.data.durationMonths} {planResult.data.durationMonths === 1 ? "month" : "months"} (display only)</> : <span className="text-slate-400">{planDenied ? "Not permitted for your role" : "Unavailable"}</span>}</Detail>
    </dl><div className="mt-6 flex flex-wrap gap-3">
      {canWrite ? <ActionLink emphasis="primary" href={`/dashboard/memberships/${encodeURIComponent(membership.id)}/edit?organization=${encodeURIComponent(membershipResult.organizationId)}`}>Edit membership</ActionLink> : null}
      <Link className="rounded-lg border border-slate-700 px-4 py-2.5 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300" href={`/dashboard/memberships?organization=${encodeURIComponent(membershipResult.organizationId)}`}>Back to memberships</Link>
    </div></section>
  </MembershipShell>;
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt><dd className="mt-1 break-words text-sm leading-relaxed text-slate-100">{children}</dd></div>;
}
