import Link from "next/link";
import type { ReactNode } from "react";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";
import { MembershipFailure } from "../_components/membership-state";
import { canReadMemberships, canUpdateMembershipAtSite, membershipFailureMessage, membershipRelationLabel, membershipRelationsVerdict, validUuid, type MembershipMemberSummary, type MembershipPlanSummary, type MembershipRelationResult } from "../contracts";
import { validateMembershipDetailRead } from "../validity";
import { MembershipValidityView } from "../_components/membership-validity";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { workspaceHref } from "../navigation";
import { MEMBERSHIP_LINK } from "../_components/membership-list";
import { formatPrice, formatSiteDate } from "@/lib/format";
import { CheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { checkoutCapabilities } from "../../deadlines/checkout-capabilities";
import { PeriodCashButton } from "../../deadlines/checkout-triggers";
import { canCollectCash, canReadCashReceipts, dateMeaningLabels, membershipPeriodsPage, paymentLabels } from "../../deadlines/contracts";

export const dynamic = "force-dynamic";

const PERIOD_LIMIT = 12;

export default async function MembershipDetailPage({ params, searchParams }: { params: Promise<{ membershipId: string }>; searchParams: Promise<{ organization?: string | string[] }> }) {
  const [{ membershipId }, query] = await Promise.all([params, searchParams]);
  const request = createCustomerApiRequester();
  const selected = await selectedOrganization(query.organization, `/dashboard/memberships/${encodeURIComponent(membershipId)}`, request);
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  if (typeof organizationId !== "string" || !validUuid(organizationId) || !validUuid(membershipId)) return <MembershipFailure failure="validation" />;
  const periodsRead = request({
    path: `/membership-periods?membershipId=${encodeURIComponent(membershipId)}&limit=${PERIOD_LIMIT}`,
    organizationId,
    validateResponse: membershipPeriodsPage(membershipId),
    authorizeOrganization: organization => canCollectCash(organization) || canReadCashReceipts(organization),
  }).catch(() => null);
  const membershipResult = await request({ path: `/memberships/${membershipId}?include=relations`, organizationId, authorizeOrganization: canReadMemberships, validateResponse: validateMembershipDetailRead });
  if (!membershipResult.ok) {
    if (membershipResult.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(organizationId, request, membershipResult);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="memberships" title="Memberships unavailable" message={membershipFailureMessage("forbidden", { organization: refused.organization, capability: "read" })} />;
      }
    }
    return <MembershipFailure failure={membershipResult.failure} code={membershipResult.code} />;
  }
  if (membershipResult.data.id.toLowerCase() !== membershipId.toLowerCase()) return <MembershipFailure failure="contract-error" />;
  const membership = membershipResult.data;
  const memberRelation = membership.relations.member;
  const planRelation = membership.relations.plan;
  const memberResult: MembershipRelationResult<MembershipMemberSummary> = memberRelation.access === "granted"
    ? { ok: true, data: memberRelation }
    : { ok: false, failure: memberRelation.access === "denied" ? "forbidden" : "not-found" };
  const planResult: MembershipRelationResult<MembershipPlanSummary> = planRelation.access === "granted"
    ? { ok: true, data: planRelation }
    : { ok: false, failure: planRelation.access === "denied" ? "forbidden" : "not-found" };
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
  const periodsResult = await periodsRead;
  const periods = periodsResult?.ok && periodsResult.organizationId === membershipResult.organizationId ? periodsResult.data : null;
  const cashTarget = {
    membershipId: membership.id,
    name: memberResult.ok ? `${memberResult.data.firstName} ${memberResult.data.lastName}` : "",
    memberNumber: "",
    site: site?.name ?? "",
  };

  return <WorkspaceShell
    organization={membershipResult.organization}
    workspace={membershipResult.workspace}
    trail={[{ label: "Memberships", href: listHref }, { label: "Membership details" }]}
  >
    <section aria-labelledby="membership-heading" className="flex flex-col gap-3">
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="membership-heading">Membership details</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Dates, current validity and the linked member and plan.</p>
    </section>

    {membershipResult.organization.status !== "active" ? <p className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground">This organization is read-only. Historical memberships remain visible where your access permits.</p> : null}

    <Card className="max-w-3xl gap-5 rounded-2xl p-5 sm:p-7">
      <dl className="grid gap-4 sm:grid-cols-2">
        <Detail label="Member">{memberResult.ok ? <Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/members/${membership.memberId}`, membershipResult.organizationId)} prefetch={false}>{memberResult.data.firstName} {memberResult.data.lastName}</Link> : <span className="text-muted-foreground">{membershipRelationLabel(memberResult.failure, "member")}</span>}</Detail>
        <Detail label="Plan">{planResult.ok ? <><Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/plans/${membership.planId}`, membershipResult.organizationId)} prefetch={false}>{planResult.data.name}</Link> · {formatPrice(planResult.data.price, planResult.data.currency)}</> : <span className="text-muted-foreground">{membershipRelationLabel(planResult.failure, "plan")}</span>}</Detail>
        <Detail label="Site">{site?.name ?? "Authorized site"}</Detail>
        <Detail label="Current status"><MembershipValidityView membership={membership} /></Detail>
        <Detail label="Start date"><time dateTime={membership.startDate}>{formatSiteDate(membership.startDate)}</time></Detail><Detail label={dateMeaningLabels.en.membershipEnds}><time dateTime={membership.endDate}>{formatSiteDate(membership.endDate)}</time></Detail>
        <Detail label="Duration">{planResult.ok ? <>{planResult.data.durationMonths} {planResult.data.durationMonths === 1 ? "month" : "months"} (display only)</> : <span className="text-muted-foreground">{membershipRelationLabel(planResult.failure, "duration")}</span>}</Detail>
      </dl>
      <div className="flex flex-wrap gap-3">
        {canWrite ? <ActionLink emphasis="primary" href={`/dashboard/memberships/${encodeURIComponent(membership.id)}/edit?organization=${encodeURIComponent(membershipResult.organizationId)}`} scroll={false}>Edit membership</ActionLink> : null}
        <Link className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 no-underline font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" href={listHref} prefetch={false}>Back to memberships</Link>
      </div>
    </Card>

    {periods ? (
      <CheckoutWorkspace capabilities={checkoutCapabilities(membershipResult.organization)} key={membershipResult.organizationId}>
        <section aria-labelledby="membership-periods-heading" lang="fr-MA" className="flex max-w-3xl flex-col gap-3">
          <h2 className="text-base font-semibold" id="membership-periods-heading">Règlements</h2>
          {periods.length ? (
            <ul className="flex flex-col gap-2">
              {periods.map(period => (
                <li key={period.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
                  <span className="text-sm">
                    {dateMeaningLabels.fr.paymentDueOn} <time dateTime={period.dueDate}>{formatSiteDate(period.dueDate)}</time> · {paymentLabels[period.paymentState]}
                  </span>
                  <PeriodCashButton paymentState={period.paymentState} target={{ ...cashTarget, periodId: period.id }} />
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Aucune période de règlement pour cet abonnement.</p>}
        </section>
      </CheckoutWorkspace>
    ) : null}
  </WorkspaceShell>;
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">{label}</dt><dd className="mt-1 break-words text-sm leading-relaxed text-foreground">{children}</dd></div>;
}
