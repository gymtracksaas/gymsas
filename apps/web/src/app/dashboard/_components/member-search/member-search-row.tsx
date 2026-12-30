import { useState } from "react";

import { SECONDARY_ACTION_CLASS } from "@/components/actions";
import { Button } from "@/components/ui/button";
import { WorkspaceLink } from "@/components/unsaved-changes";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { memberReference } from "@/lib/member-code";
import { membershipDateText, membershipPaymentText } from "../../_lib/membership-payment";
import { insuranceStatusText } from "../../members/insurance-contracts";
import { matchReasonLabel, searchReminderFacts, type FoundMember, type MemberSearchItem } from "../../_lib/member-search-result";
import { MemberPaymentActions } from "../../members/_components/member-membership-summary";
import { memberDetailHref, memberFullName } from "../../members/contracts";
import { workspaceHref } from "../../_lib/workspace-href";
import { MessageButton } from "../member-message/message-button";
import { PhoneForm, usePhoneForm } from "../member-message/phone-form";

function MissingPhone({ member, name, onSaved, organizationId }: {
  member: FoundMember;
  name: string;
  onSaved: () => void;
  organizationId: string;
}) {
  const [revision] = useState(currentSessionRevision);
  const form = usePhoneForm({
    isCurrent: () => currentSessionRevision() === revision,
    memberId: member.id,
    onSaved,
    organizationId,
  });
  return <PhoneForm form={form} label={`Ajouter un numéro : ${name}`} memberId={member.id} onLeave={null} organizationId={organizationId} />;
}

function WhatsappAction({ item, name }: { item: MemberSearchItem; name: string }) {
  const { member, membershipSummary } = item;
  if (!item.canMessage || !membershipSummary?.membershipId) return null;
  if (!member.phone) {
    return <Button aria-label={`WhatsApp : ${name}, sans numéro`} disabled size="operational" type="button" variant="outline">WhatsApp</Button>;
  }
  return (
    <MessageButton
      size="operational"
      subject={{
        membershipId: membershipSummary.membershipId,
        memberId: member.id,
        siteId: member.siteId,
        name,
        firstName: member.firstName,
        memberCode: member.memberCode,
        phone: member.phone,
        facts: searchReminderFacts(membershipSummary),
      }}
      variant="outline"
    >
      WhatsApp
    </MessageButton>
  );
}

export function MemberSearchRow({ item, onLeave, onPhoneSaved, organizationId }: {
  item: MemberSearchItem;
  onLeave: () => void;
  onPhoneSaved: () => void;
  organizationId: string;
}) {
  const { member, membershipSummary, siteName } = item;
  const name = memberFullName(member);
  return (
    <li className="flex flex-col gap-2 px-3 py-3" data-search-choice>
      <div className="min-w-0">
        <p className="break-words">
          <span className="font-medium">{name}</span>
          {" "}
          <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">{memberReference(member)}</span>
        </p>
        <p className="text-sm break-words text-muted-foreground">
          {siteName} · Trouvé par : {matchReasonLabel(item.matchReason)}
          {member.status === "inactive" ? " · Inactif" : null}
          {member.archivedAt ? " · Archivé" : null}
        </p>
      </div>
      {membershipSummary === undefined ? null : (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {membershipSummary ? <p className="font-medium">{membershipPaymentText(membershipSummary)}</p> : null}
          <p className="text-muted-foreground tabular-nums">{membershipSummary ? membershipDateText(membershipSummary) : "Sans abonnement"}</p>
        </div>
      )}
      {item.insuranceSummary ? <p className="text-sm text-muted-foreground">{insuranceStatusText(item.insuranceSummary)}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <WorkspaceLink
          aria-haspopup="dialog"
          aria-label={`Voir le profil : ${name}`}
          className={`${SECONDARY_ACTION_CLASS} max-sm:w-auto`}
          href={memberDetailHref(member.id, organizationId)}
          onNavigate={onLeave}
          scroll={false}
        >
          Voir le profil
        </WorkspaceLink>
        <WhatsappAction item={item} name={name} />
        {membershipSummary ? <MemberPaymentActions member={member} siteName={siteName} summary={membershipSummary} /> : null}
        {membershipSummary === null && item.canAddMembership ? (
          <WorkspaceLink
            aria-haspopup="dialog"
            className={`${SECONDARY_ACTION_CLASS} max-sm:w-auto`}
            href={workspaceHref("/dashboard/memberships/new", organizationId, { memberId: member.id })}
            onNavigate={onLeave}
            scroll={false}
          >
            Ajouter un abonnement
          </WorkspaceLink>
        ) : null}
        {!member.phone && item.canEditPhone ? (
          <MissingPhone member={member} name={name} onSaved={onPhoneSaved} organizationId={organizationId} />
        ) : null}
      </div>
    </li>
  );
}
