"use client";

import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { DiscardChangesDialog, useUnsavedChanges } from "@/components/unsaved-changes";
import { Button } from "@/components/ui/button";
import { DialogActions } from "@/components/ui/dialog";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/select";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { formatMad, formatSiteDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { dateMeaningLabels } from "../../deadlines/contracts";
import { receiptText, type ReceiptOperation, type ReceiptSummary } from "../../deadlines/receipt";
import { parseMessageCheckOutcome } from "./check";
import { isLongMessage, whatsappDigits } from "./link";
import type { MessageScope } from "./message-scope";
import {
  composedMessage,
  detailValues,
  fillText,
  messageLabels,
  messageText,
  missingNotice,
  reminderMessageKey,
  type MessageKey,
} from "./message-templates";
import {
  answeredState,
  BLOCKED_WINDOW_MESSAGE,
  LONG_MESSAGE_WARNING,
  messageCheckBody,
  NO_PHONE_MESSAGE,
  reminderKind,
  stoppedMessage,
  type ClosureFacts,
  type MessageState,
  type ReceiptFacts,
  type ReminderFacts,
} from "./message-state";
import { PhoneForm, usePhoneForm } from "./phone-form";
import { postForJson } from "./post-for-json";
import { RecentReminder } from "./recent-reminder";
import type { ChangeDraft, MessageDraft } from "./sent-question";
import { SentQuestionPanel } from "./sent-question-panel";
import { messageLanguages, owesMoney, receiptWords, type MessageLanguage } from "./texts";
import type { SavedTextsRead } from "./use-saved-texts";
import { createWhatsappOpener, openEmptyWindow } from "./window-flow";

export type MessageSubject = {
  membershipId: string;
  memberId: string;
  siteId: string;
  name: string;
  firstName: string | null;
  memberCode: string | null;
  phone: string | null;
} & (
  | { facts: ReminderFacts }
  | { facts: ClosureFacts }
  | { facts: ReceiptFacts; welcome: true }
  | { facts: ReceiptFacts; receipt: ReceiptSummary; operation: ReceiptOperation; timeZone: string }
);

export type QueueHandlers = {
  focusNext: () => void;
  onBusyChange: (busy: boolean) => void;
  onConfirmed: () => void;
  onStopped: (status: Exclude<ReminderFacts["status"], "current">) => void;
};

function reason(facts: MessageState["facts"], kind: MessageKey, exempt: boolean): string {
  if (kind === "welcome") return messageLabels.welcome;
  if (facts.purpose === "closure") return messageLabels.closure;
  if (facts.purpose === "receipt") return exempt ? receiptWords.fr.freeTitle : receiptWords.fr.title;
  if (owesMoney(facts.amountMinor)) return "Paiement à régler";
  return facts.ended ? "Abonnement terminé" : "Abonnement bientôt terminé";
}

export function MessageBody({ draft, onAccessRefused, onDenied, onDraft, onLeave, onPhoneChange, queue, revision, savedTexts, scope, subject }: {
  draft: MessageDraft;
  onAccessRefused: () => void;
  onDenied: (notice: string, reason: "session" | "access") => void;
  onDraft: ChangeDraft;
  onLeave: (() => void) | null;
  onPhoneChange: (phone: string | null) => void;
  queue?: QueueHandlers;
  revision: string | null;
  savedTexts: SavedTextsRead;
  scope: MessageScope;
  subject: MessageSubject;
}) {
  const fieldId = useId();
  const [state, setState] = useState<MessageState>({ phone: subject.phone || null, facts: subject.facts, lock: null });
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(false);
  const [checking, setChecking] = useState(false);
  const [blockedHref, setBlockedHref] = useState("");
  const [openings, setOpenings] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [opener] = useState(createWhatsappOpener);
  const guard = useUnsavedChanges();
  const { track, run: askBefore, saved: forgetEdit } = guard;
  const openButton = useRef<HTMLButtonElement>(null);
  const phoneSaved = useRef(false);
  const isCurrent = () => currentSessionRevision() === revision;

  function clearOutcome() {
    setNotice("");
    setRetry(false);
    setBlockedHref("");
  }

  const phoneForm = usePhoneForm({
    isCurrent,
    memberId: subject.memberId,
    onSaved: (saved) => {
      setState((current) => ({ ...current, phone: saved }));
      onPhoneChange(saved);
      clearOutcome();
      setNotice("Numéro enregistré.");
      phoneSaved.current = true;
    },
    organizationId: scope.organizationId,
  });
  const { saving } = phoneForm;
  const { language } = draft;
  const busy = checking || confirming || saving;
  const reportBusy = queue?.onBusyChange;

  useEffect(() => {
    if (saving || !phoneSaved.current) return;
    phoneSaved.current = false;
    openButton.current?.focus();
  }, [saving]);

  useEffect(() => () => opener.cancel(), [opener]);

  useEffect(() => {
    reportBusy?.(busy);
    return () => reportBusy?.(false);
  }, [busy, reportBusy]);

  const { phone, facts, lock } = state;
  const receipt = "receipt" in subject ? subject.receipt : null;
  const isWelcome = "welcome" in subject;
  const kind = isWelcome ? "welcome" : facts.purpose === "closure" ? "closure" : facts.purpose === "receipt" ? "receipt" : reminderMessageKey(facts);
  const template = messageText(savedTexts.items, kind, language);
  const values = detailValues({
    amountMinor: facts.purpose === "reminder" ? facts.amountMinor : null,
    endDate: facts.endDate,
    firstName: subject.firstName,
    gym: scope.organizationName,
    memberCode: subject.memberCode,
  });
  const prepared = fillText(template.body, values);
  const preparedClosing = template.closing === null ? null : fillText(template.closing, values);
  const written = draft.text ?? prepared.text;
  const writtenClosing = draft.closing ?? preparedClosing?.text ?? null;
  const loading = savedTexts.status === "loading";
  const missing = loading ? "" : missingNotice([
    ...(draft.text === null ? prepared.missing : []),
    ...(draft.closing === null ? preparedClosing?.missing ?? [] : []),
  ]);
  const receiptLines = facts.purpose === "receipt" && "receipt" in subject
    ? receiptText({ ...subject.receipt, startDate: facts.startDate, endDate: facts.endDate }, subject.timeZone, subject.operation,
      { language, cancelled: facts.status === "cancelled", gymName: subject.receipt.gymName ?? scope.organizationName })
    : "";
  const message = loading ? "" : composedMessage(written, receiptLines, writtenClosing ?? "");
  const usablePhone = whatsappDigits(phone) !== null;
  const stopped = stoppedMessage(state, isWelcome);
  const canEditPhone = scope.editableSiteIds.includes(subject.siteId.toLowerCase());
  const canOpen = usablePhone && !stopped && message !== "" && !saving;
  const lang = messageLanguages.find((item) => item.key === language)?.lang;

  function changeLanguage(next: MessageLanguage) {
    const apply = () => {
      onDraft((current) => ({ ...current, language: next, text: null, closing: null }));
      clearOutcome();
      forgetEdit();
    };
    askBefore(apply, (draft.text !== null && draft.text !== prepared.text) ||
      (draft.closing !== null && draft.closing !== (preparedClosing?.text ?? "")));
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(message);
      setNotice("Message copié.");
    } catch {
      setNotice("Copie impossible. Sélectionnez le texte du message.");
    }
  }

  function askWhetherSent() {
    if (facts.purpose !== "reminder" || confirming) return;
    draft.question.ask({ kind: reminderKind(facts), language, periodId: facts.periodId });
    onDraft((current) => ({ ...current, asked: current.asked ?? "open" }));
    setOpenings((count) => count + 1);
  }

  async function openWhatsapp(event: MouseEvent<HTMLButtonElement>) {
    const check = messageCheckBody(state);
    if (!check || !canOpen || checking || confirming || event.detail > 1) return;
    clearOutcome();
    setChecking(true);
    const result = await opener.open({
      message,
      openWindow: openEmptyWindow,
      check: async (signal) => parseMessageCheckOutcome(
        await postForJson("/dashboard/deadlines/message-check", { organizationId: scope.organizationId, membershipId: subject.membershipId, check }, signal),
        check.purpose,
      ),
      isCurrent,
    });
    if (result.kind === "ignored") return;
    setChecking(false);
    if (result.kind === "opened") {
      setNotice("WhatsApp est ouvert dans une autre fenêtre. Vérifiez le message avant de l’envoyer.");
      askWhetherSent();
    } else if (result.kind === "closed") {
      setNotice("La fenêtre a été fermée. Sélectionnez de nouveau Ouvrir WhatsApp.");
    } else if (result.kind === "blocked") {
      setBlockedHref(result.href);
      setNotice(BLOCKED_WINDOW_MESSAGE);
    } else {
      const { outcome } = result;
      const answered = answeredState(state, outcome);
      if (outcome.result === "details-hidden" || (outcome.result === "denied" && outcome.reason === "access")) onAccessRefused();
      if (outcome.result === "denied") {
        onDenied(answered.notice, outcome.reason);
        return;
      }
      setState(answered.state);
      setNotice(answered.notice);
      setRetry(outcome.result === "unavailable");
      if (answered.state.phone !== phone) onPhoneChange(answered.state.phone);
      const next = answered.state.facts;
      if (next.purpose === "reminder" && next.status !== "current") queue?.onStopped(next.status);
    }
  }

  const rows: Array<[string, string]> = [
    ["Téléphone", phone ?? "Aucun numéro"],
    ["Motif", reason(facts, kind, receipt?.exempt ?? false)],
  ];
  if (facts.purpose === "closure") {
    rows.push([dateMeaningLabels.membershipEnds, formatSiteDate(facts.endDate)]);
  }
  if (facts.purpose === "reminder") {
    if (facts.endDate) rows.push([dateMeaningLabels.membershipEnds, formatSiteDate(facts.endDate)]);
    if (facts.dueDate && owesMoney(facts.amountMinor)) rows.push([dateMeaningLabels.paymentDueOn, formatSiteDate(facts.dueDate)]);
    if (owesMoney(facts.amountMinor)) rows.push(["Reste à payer", formatMad(facts.amountMinor)]);
  }

  return (
    <>
      <div className="mt-2 space-y-4">
        <dl className="space-y-1 rounded-xl bg-muted px-4 py-3 text-sm tabular-nums">
          {rows.map(([term, value]) => (
            <div className="flex flex-wrap justify-between gap-x-4" key={term}>
              <dt className="text-muted-foreground">{term}</dt>
              <dd className="text-right font-medium wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>

        {stopped ? <p className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground" role="alert">{stopped}</p> : null}

        {facts.purpose === "reminder" ? (
          <RecentReminder kind={reminderKind(facts)} memberId={subject.memberId} organizationId={scope.organizationId} siteId={subject.siteId} />
        ) : null}

        {usablePhone || lock ? null : canEditPhone
          ? <PhoneForm form={phoneForm} memberId={subject.memberId} onLeave={onLeave} organizationId={scope.organizationId} />
          : <p className="text-sm text-muted-foreground">{NO_PHONE_MESSAGE}</p>}

        <div className="space-y-1.5">
          <FieldLabel htmlFor={`${fieldId}-language`}>Langue du message</FieldLabel>
          <NativeSelect
            disabled={checking}
            id={`${fieldId}-language`}
            onChange={(event) => {
              const next = messageLanguages.find((item) => item.key === event.target.value);
              if (next) changeLanguage(next.key);
            }}
            value={language}
          >
            {messageLanguages.map((item) => <option key={item.key} lang={item.lang} value={item.key}>{item.label}</option>)}
          </NativeSelect>
        </div>

        {savedTexts.status === "failed" || savedTexts.status === "retrying" ? (
          <div className="space-y-2 rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground">
            <p role="alert">Les textes de votre salle n’ont pas pu être chargés. Voici le texte par défaut.</p>
            <Button
              aria-disabled={savedTexts.status === "retrying" || undefined}
              aria-label={savedTexts.status === "retrying" ? undefined : "Réessayer de charger les textes"}
              className="aria-disabled:opacity-50"
              onClick={() => {
                if (savedTexts.status !== "failed") return;
                clearOutcome();
                savedTexts.retry();
              }}
              size="operational"
              type="button"
              variant="outline"
            >
              {savedTexts.status === "retrying" ? "Chargement…" : "Réessayer"}
            </Button>
          </div>
        ) : null}

        {loading ? (
          <p className="min-h-32 text-sm text-muted-foreground" role="status">Chargement du message…</p>
        ) : (
          <div className="space-y-4" ref={track}>
            <div className="space-y-1.5">
              <FieldLabel htmlFor={`${fieldId}-message`}>{receipt ? "Introduction" : "Message"}</FieldLabel>
              <textarea
                className={cn(operationalFieldClass, "block h-auto min-h-32 resize-y py-2")}
                dir="auto"
                id={`${fieldId}-message`}
                lang={lang}
                name="message"
                onChange={(event) => {
                  const text = event.target.value;
                  onDraft((current) => ({ ...current, text }));
                  clearOutcome();
                }}
                readOnly={checking}
                rows={receipt ? 3 : 5}
                value={written}
              />
              <p className="text-sm text-warning-foreground empty:sr-only" role="status">{missing}</p>
            </div>

            {receiptLines ? (
              <section aria-label="Reçu ajouté au message" className="space-y-1.5">
                <p className="text-sm font-medium">Reçu ajouté au message</p>
                <p className="rounded-lg border border-border bg-muted px-3 py-2 text-sm whitespace-pre-line wrap-anywhere tabular-nums" lang={lang}>{receiptLines}</p>
              </section>
            ) : null}

            {receipt && writtenClosing !== null ? (
              <div className="space-y-1.5">
                <FieldLabel htmlFor={`${fieldId}-closing`}>Fin du message</FieldLabel>
                <textarea
                  className={cn(operationalFieldClass, "block h-auto min-h-20 resize-y py-2")}
                  dir="auto"
                  id={`${fieldId}-closing`}
                  lang={lang}
                  name="closing"
                  onChange={(event) => {
                    const closing = event.target.value;
                    onDraft((current) => ({ ...current, closing }));
                    clearOutcome();
                  }}
                  readOnly={checking}
                  rows={2}
                  value={writtenClosing}
                />
              </div>
            ) : null}
          </div>
        )}

        {isLongMessage(phone, message) ? <p className="text-sm text-warning-foreground" role="status">{LONG_MESSAGE_WARNING}</p> : null}
        <p aria-live="polite" className="text-sm empty:sr-only" role="status">{checking ? "Vérification…" : confirming ? "Enregistrement…" : notice}</p>
        {blockedHref ? (
          <Button asChild className="w-full" size="operational" variant="outline">
            <a href={blockedHref} onClick={askWhetherSent} rel="noopener noreferrer" target="_blank">Ouvrir WhatsApp dans un nouvel onglet</a>
          </Button>
        ) : null}

        {draft.asked ? (
          <SentQuestionPanel
            blocked={checking}
            confirming={confirming}
            draft={draft}
            memberId={subject.memberId}
            membershipId={subject.membershipId}
            onConfirming={setConfirming}
            onDenied={(refusal, refused) => {
              if (refused === "access") onAccessRefused();
              onDenied(refusal, refused);
            }}
            onDraft={onDraft}
            onNotice={setNotice}
            onSaved={queue?.onConfirmed}
            opening={openings}
            organizationId={scope.organizationId}
            returnFocus={(saved) => {
              if (saved && queue) queue.focusNext();
              else openButton.current?.focus();
            }}
            revision={revision}
          />
        ) : null}

        <DialogActions>
          <Button disabled={message === "" || lock === "hidden"} onClick={copy} size="operational" type="button" variant="outline">Copier le message</Button>
          <Button
            aria-disabled={checking || confirming || undefined}
            className="aria-disabled:opacity-50"
            disabled={!canOpen}
            onClick={openWhatsapp}
            ref={openButton}
            size="operational"
            type="button"
          >
            {retry ? "Réessayer" : "Ouvrir WhatsApp"}
          </Button>
        </DialogActions>
      </div>
      <DiscardChangesDialog guard={guard} />
    </>
  );
}
