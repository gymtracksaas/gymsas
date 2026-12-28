"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { MessageScope } from "./message-scope";
import { NO_PHONE_MESSAGE } from "./message-state";
import { PhoneForm, usePhoneForm } from "./phone-form";
import { queueSummary, type QueueMember, type ReminderQueue } from "./queue";

function SummaryList({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section aria-label={title} className="space-y-2">
      <h4 className="text-sm font-medium">{title}</h4>
      <ul className="divide-y divide-border rounded-xl border border-border text-sm">{children}</ul>
    </section>
  );
}

function MissingNumber({ canEdit, isCurrent, member, onAdded, onBusyChange, onPrepare, organizationId }: {
  canEdit: boolean;
  isCurrent: () => boolean;
  member: QueueMember;
  onAdded: (phone: string | null) => void;
  onBusyChange: (busy: boolean) => void;
  onPrepare: () => void;
  organizationId: string;
}) {
  const prepareButton = useRef<HTMLButtonElement>(null);
  const justSaved = useRef(false);
  const { memberId } = member.start;
  const form = usePhoneForm({
    isCurrent,
    memberId,
    onSaved: (phone) => {
      justSaved.current = true;
      onAdded(phone);
    },
    organizationId,
  });
  const { saving } = form;

  useEffect(() => {
    if (saving || !justSaved.current) return;
    justSaved.current = false;
    prepareButton.current?.focus();
  }, [saving]);

  useEffect(() => {
    onBusyChange(saving);
    return () => onBusyChange(false);
  }, [onBusyChange, saving]);

  return (
    <li className="space-y-2 px-4 py-3">
      <p className="font-medium wrap-anywhere">{member.name}</p>
      <p className="text-muted-foreground empty:sr-only" role="status">{member.numberAdded ? "Numéro enregistré." : ""}</p>
      {member.numberAdded ? (
        <Button aria-label={`Préparer le message : ${member.name}`} disabled={saving} onClick={onPrepare} ref={prepareButton} size="operational" type="button">Préparer le message</Button>
      ) : canEdit
        ? <PhoneForm form={form} label={`Ajouter un numéro : ${member.name}`} memberId={memberId} onLeave={null} organizationId={organizationId} />
        : <p className="text-muted-foreground">{NO_PHONE_MESSAGE}</p>}
    </li>
  );
}

export function QueueSummary({ isCurrent, onAdded, onBusyChange, onPrepare, queue, scope }: {
  isCurrent: () => boolean;
  onAdded: (membershipId: string, phone: string | null) => void;
  onBusyChange: (busy: boolean) => void;
  onPrepare: (membershipId: string) => void;
  queue: ReminderQueue;
  scope: MessageScope;
}) {
  const { confirmed, passed, withoutNumber } = queueSummary(queue);
  return (
    <div className="space-y-5">
      {confirmed.length ? (
        <SummaryList title={`Rappels confirmés (${confirmed.length})`}>
          {confirmed.map(({ name, start }) => <li className="px-4 py-3 wrap-anywhere" key={start.membershipId}>{name}</li>)}
        </SummaryList>
      ) : <p className="text-sm text-muted-foreground">Aucun rappel confirmé.</p>}
      {passed.length ? (
        <SummaryList title={`Membres passés (${passed.length})`}>
          {passed.map(({ member, reason }) => (
            <li className="flex flex-wrap justify-between gap-x-4 px-4 py-3" key={member.start.membershipId}>
              <span className="font-medium wrap-anywhere">{member.name}</span>
              <span className="text-muted-foreground">{reason}</span>
            </li>
          ))}
        </SummaryList>
      ) : null}
      {withoutNumber.length ? (
        <SummaryList title={`Membres sans numéro (${withoutNumber.length})`}>
          {withoutNumber.map((member) => {
            const { membershipId, siteId } = member.start;
            return (
              <MissingNumber
                canEdit={scope.editableSiteIds.includes(siteId.toLowerCase())}
                isCurrent={isCurrent}
                key={membershipId}
                member={member}
                onAdded={(phone) => onAdded(membershipId, phone)}
                onBusyChange={onBusyChange}
                onPrepare={() => onPrepare(membershipId)}
                organizationId={scope.organizationId}
              />
            );
          })}
        </SummaryList>
      ) : null}
    </div>
  );
}
