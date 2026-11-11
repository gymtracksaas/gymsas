import Link from "next/link";
import type { ReactNode } from "react";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { MembershipFailure } from "../_components/membership-state";
import { canUpdateMembershipAtSite, membershipRelationLabel, membershipRelationsVerdict, validateMember, validatePlan, validUuid } from "../contracts";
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
  // without the matching read grant is denied those reads (403): the relation
  // is not readable for this role, and the page says so instead of pretending
  // it is gone, while the membership itself stays readable. A relation that is
  // genuinely missing (404) keeps the "unavailable" wording. Any other failure
  // (an outage, a malformed answer) still fails the page: an outage must never
  // look like a missing relation.
  // Each SUCCESSFUL relation is validated on its own against the membership it
  // belongs to, whether or not the other one was readable: a Member that is
  // not this membership's Member, or that belongs to another organization or
  // site, is a contract error even when the Plan was denied.
  const verdict = membershipRelationsVerdict({
    membership,
    member: memberResult,
    plan: planResult,
    organizationId,
  });
  if (verdict.kind === "contract-error") return <MembershipFailure failure="contract-error" />;
  if (verdict.kind === "failed") return <MembershipFailure failure={verdict.failure} />;
  const site = membershipResult.organization.sites.find((item) => item.id.toLowerCase() === membership.siteId.toLowerCase());
  const canWrite = canUpdateMembershipAtSite(membershipResult.organization, membership.siteId);
  const listHref = `/dashboard/memberships?organization=${encodeURIComponent(membershipResult.organizationId)}`;

  return <WorkspaceShell
    activeKey="memberships"
    organization={membershipResult.organization}
    trail={[{ label: "Memberships", href: listHref }, { label: "Membership details" }]}
  >
    <section aria-labelledby="membership-heading" className="flex flex-col gap-3">
      <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">{DASHBOARD_EYEBROW}</p>
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="membership-heading">Membership details</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Dates, current validity and the linked member and plan.</p>
    </section>

    {membershipResult.organization.status !== "active" ? <p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">This organization is read-only. Historical memberships remain visible where your access permits.</p> : null}

    <Card className="max-w-3xl gap-5 rounded-2xl p-5 sm:p-7">
      <dl className="grid gap-4 sm:grid-cols-2">
        <Detail label="Member">{memberResult.ok ? <Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/members/${membership.memberId}`, membershipResult.organizationId)}>{memberResult.data.firstName} {memberResult.data.lastName}</Link> : <span className="text-muted-foreground">{membershipRelationLabel(memberResult.failure, "member")}</span>}</Detail>
        <Detail label="Plan">{planResult.ok ? <><Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/plans/${membership.planId}`, membershipResult.organizationId)}>{planResult.data.name}</Link> · {planResult.data.price} {planResult.data.currency}</> : <span className="text-muted-foreground">{membershipRelationLabel(planResult.failure, "plan")}</span>}</Detail>
        <Detail label="Site">{site?.name ?? "Authorized site"}</Detail>
        <Detail label="Current status"><MembershipValidityView membership={membership} /></Detail>
        <Detail label="Start date">{membership.startDate}</Detail><Detail label="End date">{membership.endDate}</Detail>
        <Detail label="Duration">{planResult.ok ? <>{planResult.data.durationMonths} {planResult.data.durationMonths === 1 ? "month" : "months"} (display only)</> : <span className="text-muted-foreground">{membershipRelationLabel(planResult.failure, "duration")}</span>}</Detail>
      </dl>
      <div className="flex flex-wrap gap-3">
        {canWrite ? <ActionLink emphasis="primary" href={`/dashboard/memberships/${encodeURIComponent(membership.id)}/edit?organization=${encodeURIComponent(membershipResult.organizationId)}`}>Edit membership</ActionLink> : null}
        <Link className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" href={listHref}>Back to memberships</Link>
      </div>
    </Card>
  </WorkspaceShell>;
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">{label}</dt><dd className="mt-1 break-words text-sm leading-relaxed text-foreground">{children}</dd></div>;
}
