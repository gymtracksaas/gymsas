"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader, focusWhenEnabled } from "@/components/ui/dialog";
import { operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { formatMad, formatPrice, formatSiteDate, formatSiteDateTime } from "@/lib/format";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { MembershipChangedNotice } from "../_components/quote-detail";
import type { MembershipChanged } from "../_lib/membership-creation";
import { priceFromMinor } from "../_lib/membership-payment";
import type { CheckoutCapabilities, CorrectionTarget } from "../deadlines/checkout-capabilities";
import { CodeButton } from "../deadlines/checkout-triggers";
import { membershipWindow } from "../deadlines/receipt";
import {
  CORRECTION_READ_PATH, cashMovement, minorFromPrice, parseCorrectionReadOutcome,
  type CashSource, type CorrectionReadOutcome, type CorrectionTerms, type PaymentCorrection,
} from "./correction-contract";
import {
  blockTexts, correctionAnswered, correctionDisplayNotice, correctionLoaded, correctionMayClose, correctionPinDemandResolved,
  correctionPinSetupNeeded, correctionPinShown, correctionRetry, effectText, initialCorrectionState, submitCorrection, type CorrectionCommand, type CorrectionState,
} from "./correction-flow";

type Step = "overview" | "return" | "replace";
type Terms = Extract<CorrectionCommand, { kind: "replace" }>;

const panelClass = "rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground tabular-nums";
const labelClass = "block space-y-1.5 text-sm font-medium";

async function readCorrection(organizationId: string, paymentId: string, signal: AbortSignal): Promise<CorrectionReadOutcome> {
  try {
    const response = await fetch(CORRECTION_READ_PATH, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, paymentId }),
      signal,
    });
    if (!response.ok) return { result: "unavailable" };
    return parseCorrectionReadOutcome(await response.json(), paymentId);
  } catch {
    return { result: "unavailable" };
  }
}

function personLabel({ name, role, self }: PaymentCorrection["people"][number]): string {
  const label = name?.trim() || (role === "owner" ? "Propriétaire" : "Assistant");
  return self ? `${label} (vous)` : label;
}

function TermsPanel({ terms }: { terms: CorrectionTerms }) {
  return <p className={panelClass}>
    <strong className="font-semibold text-foreground">{terms.planName}</strong> · {formatMad(terms.priceMinor)}<br />
    Du {formatSiteDate(terms.startDate)} au {formatSiteDate(terms.endDate)}
  </p>;
}

function PaymentLinks({ payment }: { payment: PaymentCorrection["payment"] }) {
  return <>
    {payment.replacesPaymentId ? <p className="break-words text-sm">Remplace le reçu {payment.replacesPaymentId}</p> : null}
    {payment.replacedByPaymentId ? <p className="break-words text-sm">Remplacé par le reçu {payment.replacedByPaymentId}</p> : null}
  </>;
}

function MoneyState({ correction, timeZone }: { correction: PaymentCorrection; timeZone: string }) {
  const { cashReturn } = correction.payment;
  if (!cashReturn) return null;
  const { status, dueMinor, returned } = cashReturn;
  return <>
    {returned ? <p className="text-sm">
      Argent rendu : <strong className="tabular-nums">{formatMad(returned.amountMinor)}</strong>, par {returned.personName?.trim() || "une personne sans nom"}, le {formatSiteDateTime(returned.returnedAt, timeZone)}
      {returned.source === "drawer" ? ", depuis la caisse." : ", hors de la caisse."}
    </p> : null}
    {dueMinor !== "0" && status === "not_recorded" ? <p className="rounded-lg border border-warning-border bg-warning/40 px-3 py-2 text-sm text-warning-foreground">
      Personne n’a noté si les <strong className="tabular-nums">{formatMad(dueMinor)}</strong> ont été rendus au membre. L’argent a-t-il été rendu ?
    </p> : null}
    {dueMinor !== "0" && status !== "not_recorded" ? <p className="rounded-lg border border-warning-border bg-warning/40 px-3 py-2 text-sm text-warning-foreground">
      À rendre : <strong className="tabular-nums">{formatMad(dueMinor)}</strong>. L’argent a-t-il été rendu au membre ?
    </p> : null}
  </>;
}

function movementText(totalMinor: string, heldMinor: string): string {
  const { kind, amountMinor } = cashMovement(totalMinor, heldMinor);
  if (kind === "collect") return `À encaisser maintenant : ${formatMad(amountMinor)}.`;
  if (kind === "return") return `À rendre ensuite : ${formatMad(amountMinor)}.`;
  return "Aucun argent à encaisser ni à rendre.";
}

export default function CorrectionDialog({ capabilities, codeSavedVersion, target, onClose, onCloseAutoFocus }: {
  capabilities: CheckoutCapabilities;
  codeSavedVersion: number;
  target: CorrectionTarget;
  onClose: (changed: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { organizationId, cashPinRequired, hasCashPin } = capabilities;
  const { paymentId } = target;
  const [version, setVersion] = useState(0);
  const [read, setRead] = useState<{ version: number; outcome: CorrectionReadOutcome } | null>(null);
  const [step, setStep] = useState<Step>("overview");
  const [state, setState] = useState<CorrectionState>(initialCorrectionState);
  const [pending, startTransition] = useTransition();
  const [keys] = useState(() => ({ cancel: crypto.randomUUID(), return: crypto.randomUUID(), replace: crypto.randomUUID() }));
  const [saved, setSaved] = useState(false);
  const [planId, setPlanId] = useState<string | null>(null);
  const [startDate, setStartDate] = useState<string | null>(null);
  const [changed, setChanged] = useState<MembershipChanged | null>(null);
  const pinRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const outcome = read?.version === version ? read.outcome : null;
  const loading = outcome === null;
  const correction = outcome?.result === "ready" ? outcome.correction : null;
  const cancelled = correction ? correction.payment.reversal !== null : target.cancelled || saved;
  const due = correction?.payment.cashReturn?.dueMinor ?? "0";
  const held = correction?.payment.cashReturn?.heldMinor ?? "0";
  const replacement = correction?.replacement ?? null;
  const canReplace = replacement !== null && replacement.blocked === null;
  const { attempt } = state;
  const terms = replacementTerms();
  const commandStep = correction !== null && (!cancelled || step !== "overview");
  const pinShown = commandStep && correctionPinShown(state, cashPinRequired);
  const needsSetup = commandStep && correctionPinSetupNeeded(state, cashPinRequired, hasCashPin, codeSavedVersion);
  const demandResolved = correctionPinDemandResolved(state, codeSavedVersion);
  const refusedAttempt = state.codeAsked ? attempt : null;
  const notice = correctionDisplayNotice(state, codeSavedVersion);

  useEffect(() => {
    const controller = new AbortController();
    void readCorrection(organizationId, paymentId, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setRead({ version, outcome: next });
      setState(current => correctionLoaded(current, next, target.cancelled));
    });
    return () => controller.abort();
  }, [organizationId, paymentId, target.cancelled, version]);

  useEffect(() => {
    if (!demandResolved && !refusedAttempt) return;
    return focusWhenEnabled(pinRef.current);
  }, [demandResolved, refusedAttempt]);

  function replacementTerms(): Terms | null {
    if (!correction?.terms || !replacement) return null;
    if (replacement.terms === "same") {
      const { planId: samePlan, startDate: from, endDate, priceMinor } = correction.terms;
      return { kind: "replace", planId: samePlan, startDate: from, endDate, price: priceFromMinor(priceMinor), heldMinor: held };
    }
    const chosen = planId ?? correction.terms.planId;
    const plan = replacement.plans.find(({ id }) => id.toLowerCase() === chosen.toLowerCase());
    const from = startDate ?? correction.terms.startDate;
    const change = changed && plan && changed.planId.toLowerCase() === plan.id.toLowerCase() ? changed : null;
    if (!plan || change?.planActive === false) return null;
    const endDate = change?.startDate === from ? change.endDate : membershipWindow(from, plan.months).endDate;
    if (!endDate) return null;
    return { kind: "replace", planId: plan.id, startDate: from, endDate, price: change?.price ?? plan.price, heldMinor: held };
  }

  function goTo(next: Step) {
    setStep(next);
    setState(current => ({ ...current, notice: "" }));
    bodyRef.current?.focus();
  }

  function close() {
    if (correctionMayClose(state, pending)) onClose(state.changed);
  }

  function reload() {
    setVersion(current => current + 1);
  }

  function commandFrom(data: FormData): CorrectionCommand | null {
    if (!cancelled) return { kind: "cancel", reason: String(data.get("reason") ?? "").trim() };
    if (step === "return") {
      const source: CashSource = data.get("source") === "other" ? "other" : "drawer";
      return { kind: "return", amountMinor: due, staffMembershipId: String(data.get("person") ?? ""), source };
    }
    return step === "replace" ? terms : null;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !correction) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const pin = pinShown ? String(data.get("pin") ?? "") : null;
    const command = attempt?.command ?? commandFrom(data);
    if (!command) return;
    const active = correctionRetry(state, pin) ?? { command, key: keys[command.kind], pin };
    form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(input => { input.value = ""; });
    startTransition(async () => {
      const result = await submitCorrection({ organizationId, paymentId, attempt: active, pinShown, retry: attempt !== null });
      setState(current => correctionAnswered(current, result, codeSavedVersion));
      if (result.kind === "changed") setChanged(result.change);
      if (result.kind !== "recorded" && result.kind !== "stale") return;
      if (result.kind === "recorded") {
        setSaved(true);
        markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
      }
      setChanged(null);
      setStep("overview");
      reload();
      bodyRef.current?.focus();
    });
  }

  const title = !cancelled ? "Annuler le paiement" : step === "return" ? "Argent rendu" : step === "replace" ? "Corriger et encaisser" : "Paiement annulé";
  const movement = terms ? cashMovement(minorFromPrice(terms.price), terms.heldMinor) : null;
  const submitLabel = attempt ? "Vérifier le résultat"
    : !cancelled ? "Confirmer l’annulation"
      : step === "return" ? "Confirmer l’argent rendu"
        : movement?.kind === "collect" ? `Encaisser · ${formatMad(movement.amountMinor)}` : "Enregistrer la correction";
  const status = pending ? "Enregistrement…" : [notice, loading ? "Chargement…" : ""].filter(Boolean).join(" ");

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent lang="fr-MA" className="sm:max-w-md" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader
          closeLabel={null}
          description={<>Espèces · {formatMad(target.amountMinor) || "Montant indisponible"} · reçu {target.receiptNumber ?? paymentId}</>}
          title={title}
        />
        <form onSubmit={submit} className="mt-2" aria-busy={loading || pending}>
          <div className="space-y-4 outline-none" ref={bodyRef} tabIndex={-1}>
            {correction && !attempt ? <>
              {step === "overview" ? <PaymentLinks payment={correction.payment} /> : null}
              {!cancelled ? <>
                {correction.terms ? <TermsPanel terms={correction.terms} /> : null}
                <p className="text-sm">Tout le paiement est annulé. {effectText(correction.effect, false, correction.terms?.priceMinor ?? null)}</p>
                <p className="text-sm text-muted-foreground">Vous direz ensuite si l’argent a été rendu au membre.</p>
              </> : null}
              {cancelled && step === "overview" ? <>
                <p className="break-words text-sm">Motif : {correction.payment.reversal?.reason}</p>
                {correction.payment.replacedByPaymentId ? null
                  : <p className="text-sm">{effectText(correction.effect, true, correction.terms?.priceMinor ?? null)}</p>}
                <MoneyState correction={correction} timeZone={outcome?.result === "ready" ? outcome.timeZone : ""} />
                {canReplace ? <p className="text-sm text-muted-foreground">
                  {held === "0" ? "Vous pouvez enregistrer le bon paiement." : "Ou gardez cet argent et enregistrez le bon paiement : seule la différence sera encaissée ou rendue."}
                </p> : null}
                {replacement?.blocked ? <p className="text-sm text-muted-foreground">{blockTexts[replacement.blocked]}</p> : null}
              </> : null}
              {step === "return" ? <>
                <p className={panelClass}>À rendre : <strong className="text-lg font-semibold text-foreground">{formatMad(due)}</strong></p>
                <label className={labelClass}><span className="block">Rendu par</span>
                  <NativeSelect name="person" required disabled={pending} defaultValue={correction.people.find(person => person.self)?.staffMembershipId ?? ""}>
                    {correction.people.filter(person => person.self).map(person => <option key={person.staffMembershipId} value={person.staffMembershipId}>{personLabel(person)}</option>)}
                  </NativeSelect>
                </label>
                <label className={labelClass}><span className="block">Argent pris dans</span>
                  <NativeSelect name="source" disabled={pending} defaultValue="drawer">
                    <option value="drawer">La caisse</option>
                    <option value="other">Un autre endroit</option>
                  </NativeSelect>
                </label>
              </> : null}
              {step === "replace" && correction.terms && replacement?.terms === "same" ? <TermsPanel terms={correction.terms} /> : null}
              {step === "replace" && correction.terms && replacement?.terms === "new" ? <>
                <label className={labelClass}><span className="block">Formule</span>
                  <NativeSelect required disabled={pending} onChange={event => setPlanId(event.target.value)}
                    value={replacement.plans.find(({ id }) => id === (planId ?? correction.terms?.planId))?.id ?? ""}>
                    <option value="">Choisir une formule</option>
                    {replacement.plans.map(plan => <option key={plan.id} value={plan.id}>{plan.name} · {formatPrice(plan.price)}</option>)}
                  </NativeSelect>
                </label>
                <label className={labelClass}><span className="block">Date de début</span>
                  <Input className={operationalFieldClass} type="date" required disabled={pending}
                    value={startDate ?? correction.terms.startDate} onChange={event => setStartDate(event.target.value)} />
                </label>
                {changed ? <MembershipChangedNotice change={changed} /> : null}
              </> : null}
              {step === "replace" && terms ? <div className={panelClass}>
                <p>Bon montant : <strong className="text-lg font-semibold text-foreground">{formatPrice(terms.price)}</strong></p>
                {replacement?.terms === "new" && terms.planId === correction.terms?.planId && terms.price !== priceFromMinor(correction.terms.priceMinor)
                  ? <p>Ancien montant : {formatMad(correction.terms.priceMinor)}. Le nouveau paiement prend le prix normal de la formule, sans promotion.</p> : null}
                {replacement?.terms === "new" ? <p>Fin de validité le {formatSiteDate(terms.endDate)}</p> : null}
                {held === "0" ? null : <p>Argent du premier paiement encore gardé : {formatMad(held)}</p>}
                <p className="mt-1 font-semibold text-foreground">{movementText(minorFromPrice(terms.price), held)}</p>
              </div> : null}
              {!cancelled ? <label className={labelClass}><span className="block">Motif de l’annulation</span>
                <Input className={operationalFieldClass} name="reason" required maxLength={500} readOnly={pending} />
              </label> : null}
            </> : null}
            {needsSetup ? <div className="flex min-w-0 flex-col items-start gap-2">
              <p className="text-sm text-muted-foreground">Aucun code de caisse n’est encore enregistré pour votre compte.</p>
              <CodeButton />
            </div> : null}
            {pinShown ? <label className={labelClass}><span className="block">Code de caisse</span>
              <Input className={operationalFieldClass} name="pin" ref={pinRef} type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="off" required readOnly={pending} />
            </label> : null}
            {outcome?.result === "denied" ? <p className="text-sm" role="alert">Ce paiement n’est plus accessible. Fermez cette fenêtre et vérifiez votre accès.</p> : null}
            {outcome?.result === "unavailable" ? <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-danger-foreground" role="alert">Les détails du paiement n’ont pas pu être chargés.</p>
              <Button onClick={reload} size="operational" type="button" variant="outline">Réessayer</Button>
            </div> : null}
            <p className="text-sm empty:sr-only" role="status" aria-live="polite">{status}</p>
          </div>
          <div className="mt-4">
            <DialogActions>
              {cancelled && step !== "overview" && !attempt
                ? <Button type="button" variant="outline" disabled={pending} onClick={() => goTo("overview")}>Retour</Button>
                : <Button type="button" variant="outline" disabled={pending || attempt !== null} onClick={close}>
                  {correction && cancelled && due !== "0" ? "Pas encore rendu" : "Fermer"}
                </Button>}
              {correction && cancelled && step === "overview" && !attempt ? <>
                {due === "0" ? null : <><Link prefetch={false} className="inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium" href={`/dashboard/cash-sessions?organization=${capabilities.organizationId}&payment=${correction.payment.id}`}>Autoriser un remboursement</Link><Button type="button" variant="outline" onClick={() => goTo("return")}>Argent rendu par moi</Button></>}
                {canReplace ? <Button type="button" onClick={() => goTo("replace")}>Corriger et encaisser</Button> : null}
              </> : null}
              {commandStep || attempt ? <Button type="submit" disabled={pending || (step === "replace" && !attempt && !terms)}>{submitLabel}</Button> : null}
            </DialogActions>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
