"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { DiscardChangesDialog, useUnsavedChanges } from "@/components/unsaved-changes";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { cn } from "@/lib/utils";
import type { DeadlineView } from "../../deadlines/contracts";
import { reminderFacts, rowReminderKind } from "../../deadlines/reminder";
import { MessageBody, type QueueHandlers } from "./message-body";
import type { MessageScope } from "./message-scope";
import { postForJson } from "./post-for-json";
import {
  addNumber,
  changeDraft,
  confirmMember,
  hasUnansweredText,
  passOver,
  receiveState,
  rememberPhone,
  shownMember,
  showMember,
  showStep,
  startQueue,
  stateMessage,
  stopMember,
  type QueueMember,
} from "./queue";
import { QueueSummary } from "./queue-summary";
import { parseReminderStateOutcome, REMINDER_STATE_PATH, type ReminderPerson, type ReminderStateOutcome, type ReminderStateRequest } from "./reminder-reads";
import type { ChangeDraft } from "./sent-question";
import { SentQuestionPanel } from "./sent-question-panel";
import { owesMoney } from "./texts";
import { useSavedTexts } from "./use-saved-texts";
import { useSessionEnd } from "./use-session-end";
import { CHECK_TIMEOUT_MS } from "./window-flow";

type StateRead = { visit: number; outcome: ReminderStateOutcome; notice?: string };

const stopReasons = { settled: "paid", renewed: "renewed", cancelled: "cancelled" } as const;

async function readState(request: ReminderStateRequest, signal: AbortSignal): Promise<ReminderStateOutcome> {
  try {
    return parseReminderStateOutcome(await postForJson(REMINDER_STATE_PATH, request, signal));
  } catch {
    return { result: "unavailable" };
  }
}

function EarlierQuestion({ member, onDenied, onDraft, organizationId, queue, revision }: {
  member: QueueMember;
  onDenied: (notice: string, reason: "session" | "access") => void;
  onDraft: ChangeDraft;
  organizationId: string;
  queue: Pick<QueueHandlers, "focusNext" | "onBusyChange" | "onConfirmed">;
  revision: string | null;
}) {
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState("");
  const { focusNext, onBusyChange, onConfirmed } = queue;

  useEffect(() => {
    onBusyChange(confirming);
    return () => onBusyChange(false);
  }, [confirming, onBusyChange]);

  return (
    <div className="space-y-4">
      <p className="text-sm empty:sr-only" role="status">{confirming ? "Enregistrement…" : notice}</p>
      {member.draft.asked ? (
        <SentQuestionPanel
          blocked={false}
          confirming={confirming}
          draft={member.draft}
          memberId={member.start.memberId}
          membershipId={member.start.membershipId}
          onConfirming={setConfirming}
          onDenied={onDenied}
          onDraft={onDraft}
          onNotice={setNotice}
          onSaved={onConfirmed}
          opening={0}
          organizationId={organizationId}
          returnFocus={focusNext}
          revision={revision}
        />
      ) : null}
    </div>
  );
}

export default function QueuePopup({ onClose, onCloseAutoFocus, partial, people, scope, view }: {
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  partial: boolean;
  people: ReminderPerson[];
  scope: MessageScope;
  view: DeadlineView;
}) {
  const [queue, setQueue] = useState(() => startQueue(people, () => crypto.randomUUID()));
  const [read, setRead] = useState<StateRead | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision] = useState(currentSessionRevision);
  const guard = useUnsavedChanges();
  const heading = useRef<HTMLHeadingElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const accessRefused = useRef(false);
  const router = useRouter();
  useSessionEnd(revision, onClose);

  const { organizationId } = scope;
  const savedTexts = useSavedTexts(organizationId);
  const { position, steps, visit } = queue;
  const member = shownMember(queue);
  const start = member?.start ?? null;
  const membershipId = start?.membershipId ?? "";
  const answer = read?.visit === visit ? read : null;
  const outcome = answer?.outcome ?? null;
  const sessionEnded = outcome?.result === "denied" && outcome.reason === "session";
  const current = outcome?.result === "current" ? outcome.item : null;
  const status = member ? answer?.notice ?? stateMessage(member, outcome) : "";

  useEffect(() => {
    heading.current?.focus();
  }, [visit]);

  useEffect(() => {
    if (!start) return;
    let left = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    void readState({
      organizationId,
      membershipId: start.membershipId,
      view,
      siteId: start.siteId,
      periodId: start.periodId,
      owed: owesMoney(start.amountMinor),
    }, controller.signal).then((received) => {
      clearTimeout(timer);
      if (left || currentSessionRevision() !== revision) return;
      if (received.result === "denied" && received.reason === "access") accessRefused.current = true;
      setRead({ visit, outcome: received });
      setQueue((latest) => receiveState(latest, start.membershipId, received));
    });
    return () => {
      left = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [organizationId, revision, start, view, visit]);

  const handlers: QueueHandlers = {
    focusNext: () => nextButton.current?.focus(),
    onBusyChange: setBusy,
    onConfirmed: () => setQueue((latest) => confirmMember(latest, membershipId)),
    onStopped: (reason) => setQueue((latest) => stopMember(latest, membershipId, stopReasons[reason])),
  };
  const onDraft: ChangeDraft = (update) => setQueue((latest) => changeDraft(latest, membershipId, update));

  function deny(notice: string, reason: "session" | "access") {
    const denied = { result: "denied", reason } as const;
    if (reason === "access") accessRefused.current = true;
    setRead({ visit, outcome: denied, notice });
    setQueue((latest) => receiveState(latest, membershipId, denied));
    heading.current?.focus();
  }

  function finish() {
    onClose();
    if (accessRefused.current) router.refresh();
  }

  function close() {
    guard.run(finish, hasUnansweredText(queue));
  }

  function navigate(event: MouseEvent<HTMLButtonElement>, change: (latest: typeof queue) => typeof queue) {
    if (!busy && event.detail < 2) setQueue(change);
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent
        {...(partial ? {} : { "aria-describedby": undefined })}
        lang="fr-MA"
        nested
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          heading.current?.focus();
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader description={partial ? "Les 500 premières lignes de la liste." : undefined} title="Préparer les rappels" />
        <div className="mt-2 space-y-4">
          <div className="space-y-1">
            <h3 className="font-semibold outline-none wrap-anywhere" ref={heading} tabIndex={-1}>
              {member ? `${member.name} · ${position + 1} sur ${steps.length}` : "Résumé"}
            </h3>
            {member?.confirmed ? <p className="text-sm text-muted-foreground">Rappel confirmé.</p> : null}
          </div>
          <p
            className={cn("text-sm wrap-anywhere empty:sr-only", outcome && status && "rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-warning-foreground")}
            role="status"
          >
            {status}
          </p>

          {!member ? (
            <QueueSummary
              isCurrent={() => currentSessionRevision() === revision}
              onAdded={(id, phone) => setQueue((latest) => addNumber(latest, id, phone))}
              onBusyChange={setBusy}
              onPrepare={(id) => { if (!busy) setQueue((latest) => showMember(latest, id)); }}
              queue={queue}
              scope={scope}
            />
          ) : null}

          {member && current ? (
            <MessageBody
              draft={member.draft}
              key={visit}
              onAccessRefused={() => { accessRefused.current = true; }}
              onDenied={deny}
              onDraft={onDraft}
              onLeave={null}
              onPhoneChange={(phone) => setQueue((latest) => rememberPhone(latest, membershipId, phone))}
              queue={handlers}
              revision={revision}
              savedTexts={savedTexts}
              scope={scope}
              subject={{
                membershipId,
                memberId: member.start.memberId,
                siteId: current.siteId,
                name: current.name,
                firstName: current.firstName,
                memberCode: current.memberCode,
                phone: current.phone,
                facts: reminderFacts(current, rowReminderKind(view, current)),
              }}
            />
          ) : null}

          {member && outcome?.result === "skipped" ? (
            <EarlierQuestion key={visit} member={member} onDenied={deny} onDraft={onDraft} organizationId={organizationId} queue={handlers} revision={revision} />
          ) : null}

          {outcome?.result === "unavailable" ? (
            <Button onClick={(event) => navigate(event, (latest) => showStep(latest, position))} size="operational" type="button" variant="outline">Réessayer</Button>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
            {steps.length && !sessionEnded ? (
              <Button
                aria-disabled={busy || undefined}
                className="aria-disabled:opacity-50"
                disabled={position === 0}
                onClick={(event) => navigate(event, (latest) => showStep(latest, position - 1))}
                size="operational"
                type="button"
                variant="outline"
              >
                Précédent
              </Button>
            ) : null}
            {member && current && !member.confirmed ? (
              <Button
                aria-disabled={busy || undefined}
                className="aria-disabled:opacity-50"
                onClick={(event) => navigate(event, (latest) => passOver(latest, membershipId))}
                size="operational"
                type="button"
                variant="ghost"
              >
                Passer
              </Button>
            ) : null}
            {member && !sessionEnded ? (
              <Button
                aria-disabled={busy || undefined}
                className="aria-disabled:opacity-50"
                key="next"
                onClick={(event) => navigate(event, (latest) => showStep(latest, position + 1))}
                ref={nextButton}
                size="operational"
                type="button"
                variant="secondary"
              >
                Suivant
              </Button>
            ) : <Button key="close" onClick={(event) => { if (event.detail < 2) close(); }} size="operational" type="button">Fermer</Button>}
          </div>
        </div>
        <DiscardChangesDialog guard={guard} />
      </DialogContent>
    </Dialog>
  );
}
