import { ActionLink } from "@/components/actions";
import { workspaceHref } from "../../_lib/workspace-href";
import { CancelUnpaidButton } from "./cancel-unpaid-button";
import { CorrectImportButton } from "./correct-import-button";
import { PeriodCollectButton, RenewButton, SettlementButton } from "../../deadlines/checkout-triggers";
import { membershipDateText, membershipPaymentText, type MembershipSummary } from "../../_lib/membership-payment";
import { memberFullName, type Member } from "../contracts";
import type { MeContextOrganization } from "@/lib/api/me-context";

export function MemberPaymentActions({ member, siteName, summary }: {
  member: Pick<Member, "id" | "fullName" | "firstName" | "lastName" | "memberCode" | "memberNumber" | "phone" | "status" | "archivedAt">;
  siteName: string;
  summary: MembershipSummary;
}) {
  const target = {
    memberId: member.id,
    name: memberFullName(member),
    memberCode: member.memberCode,
    memberNumber: member.memberNumber ?? "",
    phone: member.phone,
    site: siteName,
  };
  if (summary.payment === "unpaid") {
    return <PeriodCollectButton target={{ ...target, membershipId: summary.dueMembershipId ?? undefined, periodId: summary.duePeriodId }} />;
  }
  if (summary.membershipId === null || member.status !== "active" || member.archivedAt) return null;
  if (summary.imported) return <RenewButton membership={{ ...target, membershipId: summary.membershipId }} />;
  return summary.payment === "unrecorded"
    ? <SettlementButton target={{ ...target, membershipId: summary.membershipId }} />
    : <RenewButton membership={{ ...target, membershipId: summary.membershipId }} />;
}

export function MemberMembershipSummary({ organization, member, siteName, summary, canCreate }: {
  organization: MeContextOrganization;
  member: Member;
  siteName: string;
  summary: MembershipSummary | null | undefined;
  canCreate: boolean;
}) {
  return <section aria-labelledby="member-membership-summary-title" className="flex min-w-0 flex-col gap-3">
    <h2 className="text-lg font-semibold" id="member-membership-summary-title">Abonnement et paiement</h2>
    {summary === undefined ? <p className="text-sm text-danger-foreground" role="alert">Les informations d’abonnement et de paiement sont indisponibles. Rechargez la page pour réessayer.</p> : null}
    {summary === null ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm">
      <div>
        <p className="font-medium text-foreground">Sans abonnement</p>
        <p className="text-muted-foreground">Aucun abonnement enregistré pour ce membre.</p>
      </div>
      {canCreate ? <ActionLink emphasis="secondary" href={workspaceHref("/dashboard/memberships/new", organization.id, { memberId: member.id })} scroll={false}>Ajouter un abonnement</ActionLink> : null}
    </div> : null}
    {summary ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm">
      <div className="min-w-0 space-y-1">
        <p><span className="text-muted-foreground">Paiement : </span><strong className="font-medium text-foreground">{membershipPaymentText(summary)}</strong></p>
        <p><span className="text-muted-foreground">Abonnement : </span><strong className="font-medium text-foreground">{membershipDateText(summary)}</strong></p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <MemberPaymentActions member={member} siteName={siteName} summary={summary} />
        {summary.imported && summary.membershipId && summary.membershipEndDate
          ? <CorrectImportButton key={summary.membershipId} organizationId={organization.id} membershipId={summary.membershipId} expectedEndDate={summary.membershipEndDate} /> : null}
        {summary.dueMembershipId
          ? <CancelUnpaidButton key={summary.dueMembershipId} organizationId={organization.id} membershipId={summary.dueMembershipId} /> : null}
      </div>
    </div> : null}
  </section>;
}
