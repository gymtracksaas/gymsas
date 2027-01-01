import { AnswerSummary, MemberAnswerDialog } from "../../_components/member-answer/answer-dialog";
import { formatMad } from "@/lib/format";
import { Suspense } from "react";

import { ActionLink } from "@/components/actions";
import { PageHeader } from "@/components/page-header";
import type { PaginationNavigation } from "@/components/pagination";
import { StatusPill } from "@/components/status";
import { memberReference } from "@/lib/member-code";
import { MOROCCO_TIME_ZONE } from "@/lib/format";
import { cn } from "@/lib/utils";
import { FormDialogBody } from "../../_components/dashboard-form-dialog";
import { Detail, DetailCard, DetailList, ReadOnlyNotice } from "../../_components/record-ui";
import { ProfilePhoto } from "../../_components/profile-photo";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { canArchiveMember, canEditMemberSite, canMoveMember, memberDetailHref, memberEditHref, memberFullName, memberListHref, memberSiteName, validUuid, type MemberListFilters } from "../contracts";
import { MemberFailure } from "../_components/member-state";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";
import { canReadMembers, pageRefusalMessage } from "../../_lib/page-access";
import { MembershipRowsSkeleton } from "@/app/dashboard/_components/loading-skeletons";
import { MembersWorkspace } from "../_components/members-workspace";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { ArchiveMemberButton } from "../_components/archive-member-button";
import { MoveMemberButton } from "../_components/move-member-button";
import { MemberMemberships } from "../_components/member-memberships";
import { MemberPayments } from "../_components/member-payments";
import { MemberPeriods } from "../_components/member-periods";
import { RecentReminders } from "../_components/recent-reminders";
import { readMemberMemberships, readMemberPeriods, sectionOffset } from "../member-profile-reads";
import { archivedOn, runningUntil } from "../member-archive";
import { memberProfileValidator, type MemberProfile } from "../profile-reminders";
import { periodReminder, type ReminderChoice } from "../member-reminders";
import { NO_MEMBERSHIPS_RIGHT, NO_PAYMENTS_RIGHT, NO_PERIODS_RIGHT } from "../profile-texts";
import { workspaceHref } from "../../_lib/workspace-href";
import { canCreateMembership, canReadMemberships } from "../../memberships/contracts";
import { checkoutCapabilities } from "../../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { CodeButton, PeriodCashButton, RenewButton } from "../../deadlines/checkout-triggers";
import { canReadPayments, canReadPeriods } from "../../deadlines/contracts";
import { ReminderButtons } from "../../deadlines/reminder-buttons";
import { CollectFees } from '../_components/collect-fees';
import { CollectInsurance } from "../_components/collect-insurance";
import { canCollectCash } from "../../deadlines/contracts";
import { MemberInsurance } from "../_components/member-insurance";
import { MemberMembershipSummary } from "../_components/member-membership-summary";

export async function MemberProfileScreen({ params, searchParams, inDialog = false }: {
  inDialog?: boolean;
  params: Promise<{ memberId: string }>;
  searchParams: Promise<MemberListFilters & { organization?: string | string[]; membershipOffset?: string | string[]; periodOffset?: string | string[]; insuranceAfterId?: string | string[]; feeAfterId?: string | string[] }>;
}) {
  const ProfileWorkspace = inDialog ? FormDialogBody : MembersWorkspace;
  const [{ memberId }, query] = await Promise.all([params, searchParams]);
  const selection = await selectedOrganization(query.organization, `/dashboard/members/${encodeURIComponent(memberId)}`);
  if ("failure" in selection) return <MemberFailure failure={selection.failure} inDialog={inDialog} />;
  if (typeof selection.organizationId !== "string") return <MemberFailure failure="validation" inDialog={inDialog} />;
  if (!validUuid(memberId)) return <MemberFailure failure="not-found" inDialog={inDialog} />;
  const feeAfterId = typeof query.feeAfterId === 'string' && validUuid(query.feeAfterId) ? query.feeAfterId : undefined;
  const insuranceAfterId = typeof query.insuranceAfterId === "string" && validUuid(query.insuranceAfterId) ? query.insuranceAfterId : undefined;
  const request = createCustomerApiRequester();
  const result = await request<MemberProfile>({
    path: `/members/${memberId.toLowerCase()}?include=profile${insuranceAfterId ? `&insuranceAfterId=${encodeURIComponent(insuranceAfterId)}` : ""}${feeAfterId ? `&feeAfterId=${encodeURIComponent(feeAfterId)}` : ""}`,
    organizationId: selection.organizationId,
    authorizeOrganization: canReadMembers,
    validateResponse: memberProfileValidator(selection.organizationId, memberId),
  });
  if (!result.ok) {
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(selection.organizationId, request, result);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="members" title="Membres indisponibles" message={pageRefusalMessage("members", refused.organization)} inDialog={inDialog} />;
      }
    }
    return <MemberFailure failure={result.failure} inDialog={inDialog} />;
  }
  const member = result.data;
  const { organization, organizationId } = result;
  const canEdit = canEditMemberSite(organization, member.siteId);
  const isArchived = member.archivedAt !== null;
  const canCreateMembershipForMember = !isArchived && member.status === "active" && (
    organization.role === "custom" ? canCreateMembership(organization) : canEdit);
  const readsMemberships = canReadMemberships(organization);
  const readsPeriods = canReadPeriods(organization);
  const canRemind = !isArchived && organization.status === "active" && canReadMembers(organization) && readsMemberships;

  const membershipOffset = sectionOffset(query.membershipOffset);
  const periodOffset = sectionOffset(query.periodOffset);
  const membershipsRead = readsMemberships && membershipOffset !== null
    ? readMemberMemberships({ request, organizationId, memberId: member.id, offset: membershipOffset })
    : null;
  const periodsRead = readsPeriods && periodOffset !== null
    ? readMemberPeriods({ request, organizationId, memberId: member.id, offset: periodOffset })
    : null;

  const memberName = memberFullName(member);
  const site = organization.sites.find((entry) => entry.id.toLowerCase() === member.siteId.toLowerCase());
  const reference = memberReference(member);
  const checkoutMember = { memberId: member.id, name: memberName, memberCode: member.memberCode, memberNumber: member.memberNumber ?? "", site: site?.name ?? "" };
  const navigation: PaginationNavigation = inDialog ? "replace" : "document";
  const sectionHref = (memberships: number | null, periods: number | null) =>
    memberDetailHref(member.id, organizationId, query, memberships || undefined, periods || undefined);
  const reminderButton = (reminder: ReminderChoice | null) => canRemind && reminder
    ? <ReminderButtons kind={reminder.kind} row={{ ...reminder, memberId: member.id, siteId: member.siteId, name: memberName, firstName: member.firstName, memberCode: member.memberCode, phone: member.phone }} />
    : null;

  return <ProfileWorkspace organization={organization} workspace={result.workspace}>
    <CheckoutWorkspace capabilities={checkoutCapabilities(organization)}>
    <div className={inDialog ? "sm:pr-12" : undefined}>
      <PageHeader
        actions={<>
          <CodeButton />
          <MemberAnswerDialog organizationId={organizationId} memberId={member.id} canRecord={canEdit} archived={isArchived} />
          <AnswerSummary answer={member.lastAnswer} />
          {canEdit ? <ActionLink emphasis="primary" href={memberEditHref(member.id, organizationId)} scroll={false}>Modifier le membre</ActionLink> : null}
          {canMoveMember(organization, member.siteId) ? <MoveMemberButton target={{
            organizationId, memberId: member.id, name: memberName, fromSiteId: member.siteId, fromSiteName: memberSiteName(organization, member.siteId),
            sites: organization.sites.filter(({ id }) => id.toLowerCase() !== member.siteId.toLowerCase()).map(({ id, name }) => ({ id, name })),
          }} /> : null}
          {canArchiveMember(organization, member.siteId) ? <ArchiveMemberButton
            renewal={member.membershipSummary?.membershipId && member.status === "active" ? { ...checkoutMember, membershipId: member.membershipSummary.membershipId } : null}
            target={{
              organizationId, memberId: member.id, siteId: member.siteId, isOwner: organization.role === "owner", name: memberName, archived: isArchived,
              runningUntil: runningUntil(member.membershipSummary), dueAmountMinor: member.membershipSummary?.dueAmountMinor ?? null,
            }}
          /> : null}
        </>}
        back={inDialog ? undefined : { href: memberListHref(organizationId, query), label: "Retour aux membres" }}
        headingId="member-heading"
        status={<>
          {reference ? <span className="text-sm text-muted-foreground tabular-nums">{reference}</span> : null}
          {" "}
          <StatusPill label={member.status === "active" ? "Actif" : "Inactif"} tone={member.status === "active" ? "positive" : "neutral"} />
          {member.archivedAt ? <> <StatusPill label={`Archivé le ${archivedOn(member.archivedAt, site?.timezone)}`} tone="caution" /></> : null}
        </>}
        title={memberName}
      />
    </div>

    {organization.status !== "active" ? <ReadOnlyNotice>Cette salle est en lecture seule. Vous pouvez voir ce membre, mais pas le modifier.</ReadOnlyNotice> : null}

    <div className={cn("grid items-start gap-5", !inDialog && "xl:grid-cols-[22rem_minmax(0,1fr)]")}>
    <DetailCard>
      <ProfilePhoto editable={canEdit} id={member.id} kind="members" label={memberName} organizationId={organizationId} photoVersion={member.photoVersion} />
      <DetailList className={inDialog ? undefined : "xl:grid-cols-1"}>
        <Detail label="Nom complet">{memberName}</Detail>
        <Detail label="Téléphone">{member.phone ?? "Non renseigné"}</Detail>
        <Detail label="E-mail">{member.email ?? "Non renseigné"}</Detail>
        <Detail label="Site">{memberSiteName(organization, member.siteId)}</Detail>
      </DetailList>
    </DetailCard>

    <div className="flex min-w-0 flex-col gap-6">
    {readsMemberships && readsPeriods ? <MemberMembershipSummary
      canCreate={canCreateMembershipForMember}
      member={member}
      organization={organization}
      siteName={site?.name ?? ""}
      summary={member.membershipSummary}
    /> : null}
    {member.insuranceSummary && member.insuranceHistory ? <MemberInsurance
      summary={member.insuranceSummary} history={member.insuranceHistory}
      firstHref={sectionHref(membershipOffset, periodOffset)} hasAnchor={insuranceAfterId !== undefined}
      nextHref={member.insuranceHistory.nextAfterId ? `${sectionHref(membershipOffset, periodOffset)}&insuranceAfterId=${encodeURIComponent(member.insuranceHistory.nextAfterId)}` : null}
    /> : null}
    {member.insuranceDue && !isArchived && canCollectCash(organization)
      ? <CollectInsurance organizationId={organizationId} memberId={member.id} siteId={member.siteId} cashPinRequired={organization.cashPinRequired} /> : null}
    {member.feeHistory && (member.feesAvailable || member.feeHistory.items.length > 0 || feeAfterId) ? <section className="space-y-2 rounded-lg border p-3" aria-label="Frais payés">
      <h2 className="font-semibold">Frais payés</h2>
      {member.feeHistory.items.length ? member.feeHistory.items.map(fee => <div key={fee.id} className="flex flex-wrap justify-between gap-2 text-sm">
        <span>{fee.name} · {fee.quantity} × {formatMad(fee.unitMinor)} · {fee.cancelled ? "Annulé" : "Payé"}</span>
        <span>{formatMad(fee.amountMinor)}</span>
      </div>) : <p className="text-sm text-muted-foreground">Aucun paiement enregistré.</p>}
      {feeAfterId ? <ActionLink emphasis="secondary" href={sectionHref(membershipOffset, periodOffset)}>Première page</ActionLink> : null}
      {member.feeHistory.nextAfterId ? <ActionLink emphasis="secondary" href={`${sectionHref(membershipOffset, periodOffset)}&feeAfterId=${encodeURIComponent(member.feeHistory.nextAfterId)}`}>Page suivante</ActionLink> : null}
    </section> : null}
    {member.feesAvailable && !isArchived && member.status === "active" && canCollectCash(organization)
      ? <CollectFees organizationId={organizationId} memberId={member.id} siteId={member.siteId} cashPinRequired={organization.cashPinRequired} /> : null}
    <section aria-labelledby="member-memberships-title" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold" id="member-memberships-title">Abonnements</h2>
        {canCreateMembershipForMember ? <ActionLink emphasis="secondary" href={workspaceHref("/dashboard/memberships/new", organizationId, { memberId: member.id })} scroll={false}>Créer un abonnement</ActionLink> : null}
      </div>
      {readsMemberships ? <Suspense fallback={<MembershipRowsSkeleton />}>
        <MemberMemberships
          organizationId={organizationId}
          membershipsRead={membershipsRead}
          periodsRead={periodsRead}
          offset={membershipOffset ?? 0}
          href={(offset) => sectionHref(offset, periodOffset)}
          navigation={navigation}
          rowAction={(membership, reminder) => <>
            {isArchived ? null : <RenewButton membership={{ ...checkoutMember, membershipId: membership.id }} />}
            {reminderButton(reminder)}
          </>}
        />
      </Suspense> : <p className="text-sm text-muted-foreground">{NO_MEMBERSHIPS_RIGHT}</p>}
    </section>

    <section aria-labelledby="member-periods-title" className="flex min-w-0 flex-col gap-3">
      <h2 className="text-lg font-semibold" id="member-periods-title">Règlements</h2>
      {readsPeriods ? <Suspense fallback={<p className="text-sm text-muted-foreground" role="status">Chargement des règlements…</p>}>
        <MemberPeriods
          periodsRead={periodsRead}
          offset={periodOffset ?? 0}
          href={(offset) => sectionHref(membershipOffset, offset)}
          navigation={navigation}
          rowAction={(period) => <>
            <PeriodCashButton paymentState={period.paymentState} target={{ ...checkoutMember, phone: member.phone, membershipId: period.membershipId, periodId: period.id }} />
            {reminderButton(periodReminder(period))}
          </>}
        />
      </Suspense> : <p className="text-sm text-muted-foreground">{NO_PERIODS_RIGHT}</p>}
    </section>

    {canReadPayments(organization)
      ? <MemberPayments key={member.id} memberId={member.id} organizationId={organizationId} target={checkoutMember} />
      : <section aria-labelledby="member-payments-title" className="flex min-w-0 flex-col gap-3">
          <h2 className="text-lg font-semibold" id="member-payments-title">Paiements</h2>
          <p className="text-sm text-muted-foreground">{NO_PAYMENTS_RIGHT}</p>
        </section>}

    {member.reminders ? <RecentReminders reminders={member.reminders} timeZone={site?.timezone ?? MOROCCO_TIME_ZONE} /> : null}
    </div>
    </div>
    </CheckoutWorkspace>
  </ProfileWorkspace>;
}
