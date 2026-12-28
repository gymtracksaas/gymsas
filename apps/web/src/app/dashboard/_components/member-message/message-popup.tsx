"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition, type FormEvent, type MouseEvent } from "react";
import { DiscardChangesDialog, useUnsavedChanges } from "@/components/unsaved-changes";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader, focusFirstField } from "@/components/ui/dialog";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { currentSessionRevision, observeSessionRevision } from "@/lib/auth/session-revision";
import { formatMad, formatSiteDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { dateMeaningLabels } from "../../deadlines/contracts";
import { receiptText, type ReceiptOperation, type ReceiptSummary } from "../../deadlines/receipt";
import { confirmReminderAction, updateMemberPhoneAction } from "../../members/actions";
import { memberDetailHref } from "../../members/contracts";
import { useDialogDismiss } from "../dashboard-form-dialog";
import { parseMessageCheckOutcome, type MessageCheckOutcome, type MessageCheckRequest } from "./check";
import { isLongMessage, whatsappDigits } from "./link";
import type { MessageScope } from "./message-scope";
import {
  answeredState,
  BLOCKED_WINDOW_MESSAGE,
  LONG_MESSAGE_WARNING,
  messageCheckBody,
  NO_PHONE_MESSAGE,
  reminderKind,
  stoppedMessage,
  type MessageState,
  type ReceiptFacts,
  type ReminderFacts,
} from "./message-state";
import { RecentReminder } from "./recent-reminder";
import { createSentQuestion } from "./sent-question";
import { SentQuestionPanel } from "./sent-question-panel";
import { messageLanguages, owesMoney, receiptIntroduction, receiptWords, reminderMessage, type MessageLanguage } from "./texts";
import { createWhatsappOpener, openEmptyWindow } from "./window-flow";

export type MessageSubject = {
  membershipId: string;
  memberId: string;
  siteId: string;
  name: string;
  phone: string | null;
} & (
  | { facts: ReminderFacts }
  | { facts: ReceiptFacts; receipt: ReceiptSummary; operation: ReceiptOperation; timeZone: string }
);

const PHONE_UNCERTAIN_MESSAGE = "Nous n’avons pas pu confirmer l’enregistrement du numéro. Ouvrez la fiche du membre avant de réessayer.";

async function requestCheck(request: MessageCheckRequest, signal: AbortSignal): Promise<MessageCheckOutcome> {
  const response = await fetch("/dashboard/deadlines/message-check", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok) return { result: "unavailable" };
  const answer: unknown = await response.json();
  return parseMessageCheckOutcome(answer, request.check.purpose);
}

function reason(facts: MessageState["facts"], exempt: boolean): string {
  if (facts.purpose === "receipt") return exempt ? receiptWords.fr.freeTitle : receiptWords.fr.title;
  if (owesMoney(facts.amountMinor)) return "Paiement à régler";
  return facts.ended ? "Abonnement terminé" : "Abonnement bientôt terminé";
}

export default function MessagePopup({ subject, scope, onClose, onCloseAutoFocus, onPhoneChange }: {
  subject: MessageSubject;
  scope: MessageScope;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onPhoneChange: (phone: string | null) => void;
}) {
  const fieldId = useId();
  const inRouteDialog = useDialogDismiss() !== null;
  const [state, setState] = useState<MessageState>({ phone: subject.phone || null, facts: subject.facts, lock: null });
  const [language, setLanguage] = useState<MessageLanguage>("fr");
  const [draft, setDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState(false);
  const [checking, setChecking] = useState(false);
  const [blockedHref, setBlockedHref] = useState("");
  const [phoneForm, setPhoneForm] = useState(false);
  const [phoneError, setPhoneError] = useState("");
  const [phoneUncertain, setPhoneUncertain] = useState(false);
  const [saving, startSaving] = useTransition();
  const [asked, setAsked] = useState<{ opening: number; uncertain: boolean } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [sentQuestion] = useState(() => createSentQuestion(() => crypto.randomUUID()));
  const [opener] = useState(createWhatsappOpener);
  const [revision] = useState(currentSessionRevision);
  const guard = useUnsavedChanges();
  const { track, run: askBefore, saved: forgetEdit } = guard;
  const openButton = useRef<HTMLButtonElement>(null);
  const questionPanel = useRef<HTMLDivElement>(null);
  const addPhoneButton = useRef<HTMLButtonElement>(null);
  const phoneSaved = useRef(false);
  const accessRefused = useRef(false);
  const router = useRouter();

  useEffect(() => {
    if (saving || !phoneSaved.current) return;
    phoneSaved.current = false;
    openButton.current?.focus();
  }, [saving]);

  useEffect(() => {
    const stopObserving = observeSessionRevision(() => {
      if (currentSessionRevision() === revision) return;
      opener.cancel();
      onClose();
    });
    return () => {
      stopObserving();
      opener.cancel();
    };
  }, [opener, onClose, revision]);

  const { phone, facts, lock } = state;
  const receipt = "receipt" in subject ? subject.receipt : null;
  const gym = scope.organizationName;
  const prepared = facts.purpose === "receipt"
    ? receiptIntroduction(language, { name: subject.name, gym })
    : reminderMessage(language, { name: subject.name, gym, endDate: facts.endDate, ended: facts.ended, amountMinor: facts.amountMinor });
  const written = draft ?? prepared;
  const receiptLines = facts.purpose === "receipt" && "receipt" in subject
    ? receiptText({ ...subject.receipt, startDate: facts.startDate, endDate: facts.endDate }, subject.timeZone, subject.operation,
      { language, cancelled: facts.status === "cancelled" })
    : "";
  const message = [written.trim() ? written : "", receiptLines].filter(Boolean).join("\n\n");
  const usablePhone = whatsappDigits(phone) !== null;
  const stopped = stoppedMessage(state);
  const canEditPhone = scope.editableSiteIds.includes(subject.siteId.toLowerCase());
  const canOpen = usablePhone && !stopped && message !== "" && !saving;
  const lang = messageLanguages.find((item) => item.key === language)?.lang;
  const isCurrent = () => currentSessionRevision() === revision;

  function close() {
    onClose();
    if (accessRefused.current) router.refresh();
  }

  function clearOutcome() {
    setNotice("");
    setRetry(false);
    setBlockedHref("");
  }

  function changeLanguage(next: MessageLanguage) {
    const apply = () => {
      setLanguage(next);
      setDraft(null);
      clearOutcome();
      forgetEdit();
    };
    if (draft === null || draft === prepared) apply();
    else askBefore(apply);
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
    sentQuestion.ask({ kind: reminderKind(facts), language, periodId: facts.periodId });
    setAsked((current) => ({ opening: (current?.opening ?? 0) + 1, uncertain: current?.uncertain ?? false }));
  }

  function leaveQuestion() {
    if (questionPanel.current?.contains(document.activeElement)) openButton.current?.focus();
    setAsked(null);
  }

  function answerNotSent() {
    if (checking || confirming) return;
    sentQuestion.dismiss();
    leaveQuestion();
    setNotice("Rien n’a été enregistré.");
  }

  function showSavedReminder() {
    if (window.location.pathname.endsWith(`/dashboard/members/${subject.memberId}`)) router.refresh();
    else markDashboardDataChanged({ sessionRevision: revision, organizationId: scope.organizationId });
  }

  async function confirmSent() {
    if (checking || confirming) return;
    setConfirming(true);
    setNotice("");
    const answer = await sentQuestion.confirm((key, reminder) =>
      confirmReminderAction(scope.organizationId, subject.membershipId, key, reminder));
    if (answer.kind === "ignored" || !isCurrent()) return;
    setConfirming(false);
    if (answer.kind === "saved") {
      leaveQuestion();
      setNotice("Rappel enregistré.");
      showSavedReminder();
      return;
    }
    setNotice(answer.notice);
    if (answer.open) {
      setAsked((current) => current && { ...current, uncertain: answer.uncertain });
      return;
    }
    leaveQuestion();
    if (answer.reason === "inactive") return;
    accessRefused.current = answer.reason === "access";
    setState((current) => ({ ...current, phone: null, lock: "denied" }));
    setDraft(null);
    setPhoneForm(false);
  }

  async function openWhatsapp(event: MouseEvent<HTMLButtonElement>) {
    const check = messageCheckBody(state);
    if (!check || !canOpen || checking || confirming || event.detail > 1) return;
    clearOutcome();
    setChecking(true);
    const result = await opener.open({
      message,
      openWindow: openEmptyWindow,
      check: (signal) => requestCheck({ organizationId: scope.organizationId, membershipId: subject.membershipId, check }, signal),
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
      accessRefused.current = outcome.result === "details-hidden" || (outcome.result === "denied" && outcome.reason === "access");
      const answered = answeredState(state, outcome);
      setState(answered.state);
      setNotice(answered.notice);
      setRetry(outcome.result === "unavailable");
      if (answered.state.lock === "denied") {
        setDraft(null);
        setPhoneForm(false);
      } else if (answered.state.phone !== phone) {
        onPhoneChange(answered.state.phone);
      }
    }
  }

  function savePhone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (saving || phoneUncertain) return;
    const entered = new FormData(event.currentTarget).get("phone");
    setPhoneError("");
    startSaving(async () => {
      try {
        const result = await updateMemberPhoneAction(scope.organizationId, subject.memberId, typeof entered === "string" ? entered : "");
        if (!isCurrent()) return;
        if (!result.ok) {
          setPhoneError(result.message);
          setPhoneUncertain(result.outcomeUnknown === true);
          return;
        }
        setState((current) => ({ ...current, phone: result.phone }));
        onPhoneChange(result.phone);
        setPhoneForm(false);
        clearOutcome();
        setNotice("Numéro enregistré.");
        phoneSaved.current = true;
      } catch {
        setPhoneError(PHONE_UNCERTAIN_MESSAGE);
        setPhoneUncertain(true);
      }
    });
  }

  if (lock === "denied") {
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent aria-describedby={undefined} lang="fr-MA" nested onCloseAutoFocus={onCloseAutoFocus}>
          <DialogHeader title="Message WhatsApp" />
          <p className="mt-2 text-sm" role="alert">{notice}</p>
          <div className="mt-5"><DialogActions><Button onClick={close} size="operational" type="button" variant="outline">Fermer</Button></DialogActions></div>
        </DialogContent>
      </Dialog>
    );
  }

  const rows: Array<[string, string]> = [
    ["Téléphone", phone ?? "Aucun numéro"],
    ["Motif", reason(facts, receipt?.exempt ?? false)],
  ];
  if (facts.purpose === "reminder") {
    if (facts.endDate) rows.push([dateMeaningLabels.membershipEnds, formatSiteDate(facts.endDate)]);
    if (facts.dueDate && owesMoney(facts.amountMinor)) rows.push([dateMeaningLabels.paymentDueOn, formatSiteDate(facts.dueDate)]);
    if (owesMoney(facts.amountMinor)) rows.push(["Reste à payer", formatMad(facts.amountMinor)]);
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent
        lang="fr-MA"
        nested
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={focusFirstField}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader description={subject.name} title="Message WhatsApp" />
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

          {usablePhone || lock ? null : canEditPhone ? (
            phoneForm ? (
              <form aria-busy={saving} className="space-y-2" onSubmit={savePhone}>
                <FieldLabel htmlFor={`${fieldId}-phone`}>Téléphone</FieldLabel>
                <Input
                  aria-describedby={phoneError ? `${fieldId}-phone-error` : undefined}
                  aria-invalid={phoneError ? true : undefined}
                  autoComplete="off"
                  autoFocus
                  className={operationalFieldClass}
                  id={`${fieldId}-phone`}
                  inputMode="tel"
                  name="phone"
                  placeholder="06 12 34 56 78"
                  readOnly={saving || phoneUncertain}
                  required
                  type="tel"
                />
                {phoneError ? <p className="text-sm text-danger-foreground" id={`${fieldId}-phone-error`} role="alert">{phoneError}</p> : null}
                <div className="flex flex-wrap gap-2">
                  {phoneUncertain ? (
                    <Button asChild size="operational" variant="outline">
                      <Link
                        href={memberDetailHref(subject.memberId, scope.organizationId)}
                        onNavigate={(event) => {
                          onClose();
                          if (inRouteDialog || !window.location.pathname.endsWith(`/dashboard/members/${subject.memberId}`)) return;
                          event.preventDefault();
                          window.location.reload();
                        }}
                        prefetch={false}
                        replace={inRouteDialog}
                        scroll={false}
                      >
                        Voir le membre
                      </Link>
                    </Button>
                  ) : (
                    <>
                      <Button disabled={saving} size="operational" type="submit">{saving ? "Enregistrement…" : "Enregistrer le numéro"}</Button>
                      <Button disabled={saving} onClick={() => {
                        setPhoneForm(false);
                        setPhoneError("");
                        requestAnimationFrame(() => addPhoneButton.current?.focus());
                      }} size="operational" type="button" variant="ghost">Annuler</Button>
                    </>
                  )}
                </div>
              </form>
            ) : <Button onClick={() => setPhoneForm(true)} ref={addPhoneButton} size="operational" type="button" variant="outline">Ajouter un numéro</Button>
          ) : <p className="text-sm text-muted-foreground">{NO_PHONE_MESSAGE}</p>}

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

          <div className="space-y-1.5" ref={track}>
            <FieldLabel htmlFor={`${fieldId}-message`}>{receipt ? "Introduction" : "Message"}</FieldLabel>
            <textarea
              className={cn(operationalFieldClass, "block h-auto min-h-32 resize-y py-2")}
              dir="auto"
              id={`${fieldId}-message`}
              lang={lang}
              name="message"
              onChange={(event) => {
                setDraft(event.target.value);
                clearOutcome();
              }}
              readOnly={checking}
              rows={receipt ? 3 : 5}
              value={written}
            />
          </div>

          {receiptLines ? (
            <section aria-label="Reçu ajouté au message" className="space-y-1.5">
              <p className="text-sm font-medium">Reçu ajouté au message</p>
              <p className="rounded-lg border border-border bg-muted px-3 py-2 text-sm whitespace-pre-line wrap-anywhere tabular-nums" lang={lang}>{receiptLines}</p>
            </section>
          ) : null}

          {isLongMessage(phone, message) ? <p className="text-sm text-warning-foreground" role="status">{LONG_MESSAGE_WARNING}</p> : null}
          <p aria-live="polite" className="text-sm empty:sr-only" role="status">{checking ? "Vérification…" : confirming ? "Enregistrement…" : notice}</p>
          {blockedHref ? (
            <Button asChild className="w-full" size="operational" variant="outline">
              <a href={blockedHref} onClick={askWhetherSent} rel="noopener noreferrer" target="_blank">Ouvrir WhatsApp dans un nouvel onglet</a>
            </Button>
          ) : null}

          {asked ? (
            <SentQuestionPanel
              busy={checking || confirming}
              onNotSent={answerNotSent}
              onSent={confirmSent}
              opening={asked.opening}
              ref={questionPanel}
              uncertain={asked.uncertain}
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
      </DialogContent>
    </Dialog>
  );
}
