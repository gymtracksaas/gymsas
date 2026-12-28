import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { PageHeader } from "@/components/page-header";
import { Detail, DetailCard, DetailList, ReadOnlyNotice, recordListClass } from "../../_components/record-ui";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";
import { MembershipFailure } from "../_components/membership-state";
import { canReadMemberships, canUpdateMembershipAtSite, membershipFailureMessage, membershipRelationLabel, membershipRelationsVerdict, validUuid, type MembershipMemberSummary, type MembershipPlanSummary, type MembershipRelationResult } from "../contracts";
import { validateMembershipDetailRead } from "../validity";
import { MembershipValidityView } from "../_components/membership-validity";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { workspaceHref } from "../../_lib/workspace-href";
import { memberFullName } from "../../members/contracts";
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
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="memberships" title="Abonnements indisponibles" message={membershipFailureMessage("forbidden", { organization: refused.organization, capability: "read" })} />;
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
    name: memberResult.ok ? memberFullName(memberResult.data) : "",
    memberCode: null,
    memberNumber: "",
    site: site?.name ?? "",
  };

  return <WorkspaceShell
    organization={membershipResult.organization}
    workspace={membershipResult.workspace}
  >
    <PageHeader
      actions={canWrite ? <ActionLink emphasis="primary" href={`/dashboard/memberships/${encodeURIComponent(membership.id)}/edit?organization=${encodeURIComponent(membershipResult.organizationId)}`} scroll={false}>Modifier l’abonnement</ActionLink> : null}
      back={{ href: listHref, label: "Retour aux abonnements" }}
      headingId="membership-heading"
      title="Détails de l’abonnement"
    />

    {membershipResult.organization.status !== "active" ? <ReadOnlyNotice>Cette salle est en lecture seule. Les anciens abonnements restent visibles selon votre accès.</ReadOnlyNotice> : null}

    <div className="grid items-start gap-5 xl:grid-cols-2">
    <DetailCard>
      <DetailList>
        <Detail label="Membre">{memberResult.ok ? <Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/members/${membership.memberId}`, membershipResult.organizationId)} prefetch={false} scroll={false}>{memberFullName(memberResult.data)}</Link> : <span className="text-muted-foreground">{membershipRelationLabel(memberResult.failure, "member")}</span>}</Detail>
        <Detail label="Formule">{planResult.ok ? <><Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/plans/${membership.planId}`, membershipResult.organizationId)} prefetch={false}>{planResult.data.name}</Link> · {formatPrice(planResult.data.price, planResult.data.currency)}</> : <span className="text-muted-foreground">{membershipRelationLabel(planResult.failure, "plan")}</span>}</Detail>
        <Detail label="Date de début"><time dateTime={membership.startDate}>{formatSiteDate(membership.startDate)}</time></Detail>
        <Detail label={dateMeaningLabels.membershipEnds}><time dateTime={membership.endDate}>{formatSiteDate(membership.endDate)}</time></Detail>
        <Detail label="Durée">{planResult.ok ? <>{planResult.data.durationMonths} mois (à titre indicatif)</> : <span className="text-muted-foreground">{membershipRelationLabel(planResult.failure, "duration")}</span>}</Detail>
        <Detail label="Site">{site?.name ?? "Site autorisé"}</Detail>
        <div className="sm:col-span-2"><Detail label="Statut actuel"><MembershipValidityView membership={membership} /></Detail></div>
      </DetailList>
    </DetailCard>

    {periods ? (
      <CheckoutWorkspace capabilities={checkoutCapabilities(membershipResult.organization)} key={membershipResult.organizationId}>
        <section aria-labelledby="membership-periods-heading" lang="fr-MA" className="flex min-w-0 flex-col gap-3">
          <h2 className="text-lg font-semibold" id="membership-periods-heading">Règlements</h2>
          {periods.length ? (
            <ul className={recordListClass}>
              {periods.map(period => (
                <li key={period.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
                  <span className="text-sm">
                    {dateMeaningLabels.paymentDueOn} <time dateTime={period.dueDate}>{formatSiteDate(period.dueDate)}</time> · {paymentLabels[period.paymentState]}
                  </span>
                  <PeriodCashButton paymentState={period.paymentState} target={{ ...cashTarget, periodId: period.id }} />
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Aucune période de règlement pour cet abonnement.</p>}
        </section>
      </CheckoutWorkspace>
    ) : null}
    </div>
  </WorkspaceShell>;
}
