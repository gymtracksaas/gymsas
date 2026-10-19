import Link from "next/link";
import { ActionLink } from "@/components/actions";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { MembershipFailure, MembershipShell } from "../_components/membership-state";
import { canManageMembershipSite, membershipRelationsMatch, validateMember, validatePlan, validUuid } from "../contracts";
import { validateMembershipRead } from "../validity";
import { MembershipValidityView } from "../_components/membership-validity";
import { selectedOrganization } from "../workspace";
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
  if (!membershipResult.ok) return <MembershipFailure failure={membershipResult.failure} />;
  if (membershipResult.data.id.toLowerCase() !== membershipId.toLowerCase()) return <MembershipFailure failure="contract-error" />;
  const membership = membershipResult.data;
  const [memberResult, planResult] = await Promise.all([
    requestCustomerApi({ path: `/members/${membership.memberId}`, organizationId: membershipResult.organizationId, validateResponse: validateMember }),
    requestCustomerApi({ path: `/membership-plans/${membership.planId}`, organizationId: membershipResult.organizationId, validateResponse: validatePlan }),
  ]);
  if (!memberResult.ok) return <MembershipFailure failure={memberResult.failure} />;
  if (!planResult.ok) return <MembershipFailure failure={planResult.failure} />;
  if (!membershipRelationsMatch(membership, memberResult.data, planResult.data, membershipResult.organizationId)) return <MembershipFailure failure="contract-error" />;
  const site = membershipResult.organization.sites.find((item) => item.id.toLowerCase() === membership.siteId.toLowerCase());
  const canWrite = canManageMembershipSite(membershipResult.organization, membership.siteId);
  return <MembershipShell organizationId={membershipResult.organizationId} title="Membership details">
    {membershipResult.organization.status !== "active" ? <p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">This organization is read-only. Historical memberships remain visible where your access permits.</p> : null}
    <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7"><dl className="grid gap-5 sm:grid-cols-2">
      <Detail label="Member"><Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/members/${membership.memberId}`, membershipResult.organizationId)}>{memberResult.data.firstName} {memberResult.data.lastName}</Link></Detail>
      <Detail label="Plan"><Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/plans/${membership.planId}`, membershipResult.organizationId)}>{planResult.data.name}</Link> · {planResult.data.price} {planResult.data.currency}</Detail>
      <Detail label="Site">{site?.name ?? "Authorized site"}</Detail>
      <Detail label="Current status"><MembershipValidityView membership={membership} /></Detail>
      <Detail label="Start date">{membership.startDate}</Detail><Detail label="End date">{membership.endDate}</Detail>
      <Detail label="Duration">{planResult.data.durationMonths} {planResult.data.durationMonths === 1 ? "month" : "months"} (display only)</Detail>
    </dl><div className="mt-6 flex flex-wrap gap-3">
      {canWrite ? <ActionLink emphasis="primary" href={`/dashboard/memberships/${encodeURIComponent(membership.id)}/edit?organization=${encodeURIComponent(membershipResult.organizationId)}`}>Edit membership</ActionLink> : null}
      <Link className="rounded-lg border border-slate-700 px-4 py-2.5 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300" href={`/dashboard/memberships?organization=${encodeURIComponent(membershipResult.organizationId)}`}>Back to memberships</Link>
    </div></section>
  </MembershipShell>;
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt><dd className="mt-1 break-words text-sm leading-relaxed text-slate-100">{children}</dd></div>;
}
