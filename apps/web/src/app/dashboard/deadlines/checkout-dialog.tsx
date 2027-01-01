"use client";

import { feesTotal } from "../_lib/fee-confirmation";
import { NativeSelect } from "@/components/ui/select";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cashCodeCopy } from "./cash-code-copy";
import { cashRecovery, cashRecoveryNext, checkoutRetryNotice, type CashRecovery } from "./checkout-recovery";
import { collectCash, configureCode, renew, settleMembership } from "./checkout-actions";
import type { CheckoutCapabilities, CheckoutTask, CorrectionTarget } from "./checkout-capabilities";
import { parseCheckoutRead, type CheckoutReadResult } from "./checkout-response";
import { checkoutMutationFields, checkoutOperation, type CheckoutMutationFields } from "./checkout-flow";
import { captureRenewalAttempt, type RenewalAttempt } from "./renewal-attempt";
import { formatMad, formatPrice, formatSiteDate, formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import { memberReference } from "@/lib/member-code";
import { membershipWindow } from "./receipt";
import { collectionReceipt } from "./collection-receipt";
import { PrepareReceipt } from "./prepare-receipt";
import { ReceiptSummaryCard } from "./receipt-summary";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { PaymentChoiceField } from "../_components/payment-choice";
import { freePlanPaymentChoice, membershipDebtNotice, paymentSubmitLabel, priceFromMinor, type MembershipSummary, type PaymentChoice } from "../_lib/membership-payment";
import type { MembershipChanged } from "../_lib/membership-creation";
import { OfferChoiceField, useOfferChoice } from "../_components/offer-choice";
import { onlyOffersChanged } from "../_lib/offers";
import { PriceChangeField } from "../_components/price-change-field";
import { finalPrice, PRICE_FORBIDDEN_MESSAGE, priceDecision, type PriceDraft } from "../_lib/price-change";
import { dayAfter, type Quote, type QuoteChange } from "../_lib/quote";
import { extrasSubmitLabel, InsuranceChoice, useInsuranceChoice } from "../_components/insurance-choice";
import { MembershipChangedNotice, QuoteChangedNotice, QuoteLines } from "../_components/quote-detail";

type Loaded<F extends (...args: never[]) => Promise<unknown>> =
  Extract<Awaited<ReturnType<F>>, { ok: true }> extends { data: infer T } ? T : never;
type CashRead = Extract<CheckoutReadResult, { kind: "cash" }>;
type SettleRead = Extract<CheckoutReadResult, { kind: "settle" }>;
type Receipt = Loaded<typeof collectCash>;
type RenewalReceipt = Extract<Loaded<typeof renew>, { kind: "saved" }>["receipt"];
const homeLinkClass = "inline-flex min-h-11 items-center text-sm font-semibold text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";
export default function CheckoutDialog({ capabilities, task, dismiss, onCloseAutoFocus, onCodeSaved, onCorrect, onRecorded }: {
  capabilities: CheckoutCapabilities;
  task: CheckoutTask;
  dismiss: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onCodeSaved?: () => void;
  onCorrect: (target: CorrectionTarget) => void;
  onRecorded?: () => void;
}) {
  const router = useRouter();
  const { organizationId: org, cashPinRequired, hasCashPin } = capabilities;
  const [period, setPeriod] = useState<CashRead["period"]>();
  const [options, setOptions] = useState<Extract<CheckoutReadResult, { kind: "renew" }>["options"]>();
  const [settlement, setSettlement] = useState<SettleRead["membership"]>();
  const [debtSummary, setDebtSummary] = useState<MembershipSummary | null | undefined>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [summary, setSummary] = useState<RenewalReceipt>();
  const [payment, setPayment] = useState<PaymentChoice | null>(null);
  const [priceDraft, setPriceDraft] = useState<PriceDraft | null>(null);
  const [changed, setChanged] = useState<MembershipChanged | null>(null);
  const [periodQuote, setPeriodQuote] = useState<Quote>();
  const [quoteChange, setQuoteChange] = useState<QuoteChange | null>(null);
  const [pinFallback, setPinFallback] = useState(false);
  const [notice, setNotice] = useState("");
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const [key] = useState(() => crypto.randomUUID());
  const [lockedFields, setLockedFields] = useState<CheckoutMutationFields | null>(null);
  const [planId, setPlan] = useState("");
  const [start, setStart] = useState("");
  const [attempt, setAttempt] = useState<RenewalAttempt | undefined>();
  const [codeMode, setCodeMode] = useState(false);
  const [codeSaved, setCodeSaved] = useState(false);
  const [recovery, setRecovery] = useState<CashRecovery | null>(null);
  const pinRef = useRef<HTMLInputElement>(null);
  const maybeRecorded = useRef(false);
  const accessRefused = useRef(false);
  const [memberGone, setMemberGone] = useState(false);
  const plan = options?.plans.find(item => item.id === planId);
  const planChange = changed?.planId.toLowerCase() === planId.toLowerCase() ? changed : null;
  const changedMatch = planChange?.startDate === start ? planChange : null;
  const displayPrice = planChange?.price ?? plan?.price ?? "";
  const { offer, offers, pickOffer, quote: renewalQuote } = useOfferChoice({ change: planChange, plan });
  const displayTotal = renewalQuote ? priceFromMinor(renewalQuote.totalMinor) : displayPrice;
  const newSite = changed?.siteName ?? quoteChange?.siteName;
  const movedTo = task.kind !== "code" && task.row.site && newSite && newSite !== task.row.site ? newSite : undefined;
  const free = displayPrice === "0.00";
  const end = changedMatch ? changedMatch.endDate : plan && start ? membershipWindow(start, plan.months).endDate : "";
  const settlePrice = settlement?.price ?? "";
  const settleFree = settlePrice === "0.00";
  const effectivePayment = task.kind === "renew"
    ? (free ? freePlanPaymentChoice(capabilities.canRenewWithCollect) : payment)
    : task.kind === "settle"
      ? (settleFree ? freePlanPaymentChoice(capabilities.canSettleWithCollect) : payment)
      : null;
  const canCollectPeriod = capabilities.canCollect && period && !receipt && !period.paymentId && ["unpaid", "overdue"].includes(period.state);
  const importedSettlement = task.kind === "settle" && debtSummary?.imported === true;
  const normalPrice = task.kind === "renew" ? displayPrice : task.kind === "settle" ? settlePrice : period ? priceFromMinor(period.amount) : "";
  const priceOffered = !done && (capabilities.canChangePrice || priceDraft !== null) && (task.kind === "cash" ? !!canCollectPeriod && !periodQuote?.lines.some(({ kind }) => kind === "discount")
    : effectivePayment === "cash" && (task.kind === "renew" ? !!plan && !free && !offer : !!settlement && !settleFree && !importedSettlement));
  const decision = priceDecision(priceOffered ? priceDraft : null, normalPrice);
  const amountToPay = finalPrice(decision, task.kind === "renew" ? displayTotal : normalPrice);
  const insuranceChoice = useInsuranceChoice(changedMatch?.insuranceConfirmation, { payment: task.kind === "cash" ? "cash" : effectivePayment, amount: amountToPay, offerId: offer?.id },
    changedMatch?.feeConfirmation ?? quoteChange?.feeConfirmation);
  const extrasLabel = task.kind === "renew" ? extrasSubmitLabel(insuranceChoice) : task.kind === "cash" ? extrasSubmitLabel(insuranceChoice, "Confirmer les ") : null;
  const debtNotice = membershipDebtNotice(debtSummary);
  const showCode = task.kind === "code" || codeMode;
  const permissionDenied = recovery === "permission";
  const pinShown = !showCode && (
    (task.kind === "cash" && (cashPinRequired || pinFallback)) ||
    (task.kind === "renew" && !!plan && (insuranceChoice.selected || (!free && effectivePayment === "cash")) && (cashPinRequired || pinFallback)) ||
    (task.kind === "settle" && !!settlement && !settleFree && effectivePayment === "cash" && (cashPinRequired || pinFallback)));
  const frozen = pending || (attempt !== undefined && !done) || !!lockedFields;

  useEffect(() => {
    if (task.kind === "code") return;
    const id = task.kind === "cash" ? task.row.periodId : task.row.membershipId;
    if (!id) return;

    const controller = new AbortController();
    async function load() {
      const response = await fetch("/dashboard/deadlines/checkout-read", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId: org, kind: task.kind, id,
          ...(task.kind === "renew" ? { memberId: task.row.memberId } : {}) }),
        signal: controller.signal,
      });
      if (!response.ok) throw Error("Checkout read failed");
      const payload: unknown = await response.json();
      const result = parseCheckoutRead(payload);
      if (controller.signal.aborted) return;
      if (!result.ok) {
        accessRefused.current = result.failure === "forbidden" || result.failure === "not-found";
        return setNotice(result.message);
      }
      if (result.kind === "renew") {
        setOptions(result.options);
        setStart(result.options.start);
        setPlan(result.options.plans.some(plan => plan.id === result.options.planId) ? result.options.planId : "");
        setDebtSummary(result.membershipSummary);
      } else if (result.kind === "settle") {
        setSettlement(result.membership);
        setDebtSummary(result.membershipSummary);
      } else if (result.kind === "cash") {
        setPeriod(result.period);
        setPeriodQuote(result.quote);
        if (result.receipt?.ok) setReceipt(result.receipt.data);
        else if (result.receipt) {
          accessRefused.current = result.receipt.failure === "forbidden";
          setNotice(result.receipt.message);
        }
      }
    }
    load().catch(() => {
      if (!controller.signal.aborted) setNotice("Impossible de charger les détails. Rouvrez cette fenêtre.");
    });
    return () => controller.abort();
  }, [org, task]);

  function close() {
    dismiss();
    if (accessRefused.current) router.refresh();
  }

  function openCode() {
    setRecovery(null);
    setNotice("");
    setCodeMode(true);
  }

  function askAgain(change: QuoteChange) {
    const { startDate, endDate, quote } = change;
    maybeRecorded.current = false;
    setLockedFields(null);
    setRecovery(null);
    setQuoteChange(change);
    if (task.kind === "cash") {
      setPeriod(current => current && { ...current, amount: quote.totalMinor, from: startDate, until: dayAfter(endDate) });
      setPeriodQuote(quote);
    } else {
      setSettlement(current => current && { ...current, startDate, endDate, price: priceFromMinor(quote.totalMinor), quote });
    }
  }

  function handleFailure(fields: CheckoutMutationFields, result: { code?: string; failure?: string; message: string; uncertain?: true; quoteChange?: QuoteChange }) {
    if (result.quoteChange) return askAgain(result.quoteChange);
    if (task.kind !== "code" && result.uncertain) {
      maybeRecorded.current = true;
      setLockedFields(fields);
      setNotice(cashCodeCopy.uncertain);
      return;
    }
    setLockedFields(null);
    const kind = cashRecovery(result);
    setRecovery(kind);
    if (kind === "permission" || result.failure === "not-found") accessRefused.current = true;
    if (result.failure === "not-found" && !maybeRecorded.current) setMemberGone(true);
    if (result.code?.startsWith("PRICE_CHANGE_")) setAttempt(undefined);
    setNotice(checkoutRetryNotice(result, maybeRecorded.current));
    if (kind === "permission" && fields.priceChange && !maybeRecorded.current) setNotice(PRICE_FORBIDDEN_MESSAGE);
    if (!kind) return;
    const next = cashRecoveryNext(kind);
    if (next === "configure") setPinFallback(true);
    if (next === "focus-code") pinRef.current?.focus();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || done) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    if (showCode) {
      const pin = String(data.get("pin") ?? "");
      const confirmation = String(data.get("confirmation") ?? "");
      if (pin !== confirmation) { setNotice(cashCodeCopy.mismatch); return; }
      form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(input => { input.value = ""; });
      setNotice("");
      startTransition(async () => {
        try {
          const result = await configureCode(org, pin, String(data.get("password")));
          if (!result.ok) return setNotice(result.message);
          setRecovery(null);
          setPinFallback(true);
          setCodeSaved(true);
          onCodeSaved?.();
          if (task.kind === "code") {
            setDone(true);
            setNotice(cashCodeCopy.saved);
          } else {
            setCodeMode(false);
            setNotice(checkoutRetryNotice({ message: cashCodeCopy.resume }, maybeRecorded.current));
          }
        } catch {
          setNotice(cashCodeCopy.uncertain);
        }
      });
      return;
    }
    const fields = checkoutMutationFields(data, pinShown, lockedFields, decision.change, insuranceChoice.fee.fields);
    const { pin } = fields;
    form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(input => { input.value = ""; });
    setNotice("");
    startTransition(async () => {
      try {
        const operation = checkoutOperation(task);
        if (operation === "renewal" && task.kind === "renew" && plan && end) {
          const chosenPayment = effectivePayment;
          if (!chosenPayment) return;
          const candidate = (changedMatch
            ? { planId: changedMatch.planId, startDate: changedMatch.startDate, endDate: changedMatch.endDate, price: changedMatch.price, payment: chosenPayment,
              ...(renewalQuote ? { quoteVersion: renewalQuote.version } : {}),
              ...(decision.change ? { priceChange: decision.change } : {}),
              ...(offer ? { offerId: offer.id } : {}) }
            : captureRenewalAttempt({ ...plan, price: displayPrice, quote: renewalQuote }, start, chosenPayment, decision.change, offer?.id));
          const active = attempt ?? (candidate ? { ...candidate, ...insuranceChoice.fields } : null);
          if (!active) return;
          if (attempt === undefined) setAttempt(active);
          const result = await renew(org, key, task.row.membershipId, active, pin);
          if (!result.ok) {
            handleFailure(fields, result);
            return;
          }
          if (result.data.kind === "changed") {
            const change = result.data.membershipChanged;
            setAttempt(undefined);
            setLockedFields(null);
            setChanged(change);
            setNotice("");
            return;
          }
          setSummary(result.data.receipt);
          if (result.data.receipt?.paymentId) {
            setReceipt({ id: result.data.receipt.paymentId, amount: result.data.receipt.amountMinor,
              receivedAt: result.data.receipt.recordedAt, receivedAtText: result.data.receipt.recordedAtText, reversed: false });
          }
          setNotice(result.data.receipt === null
            ? "Abonnement renouvelé non payé du " + formatSiteDate(active.startDate) + " au " + formatSiteDate(active.endDate) + "."
            : "Abonnement renouvelé du " + formatSiteDate(active.startDate) + " au " + formatSiteDate(active.endDate) + ".");
        } else if (operation === "settlement" && task.kind === "settle" && settlement) {
          const chosenPayment = effectivePayment;
          if (!chosenPayment) return;
          const result = await settleMembership(org, key, task.row.membershipId, { price: settlement.price, payment: chosenPayment,
            ...(settlement.quote ? { quoteVersion: settlement.quote.version } : {}),
            ...(fields.priceChange ? { priceChange: fields.priceChange } : {}) }, pin);
          if (!result.ok) {
            handleFailure(fields, result);
            return;
          }
          setSummary(result.data.receipt);
          setNotice(result.data.receipt === null
            ? "Abonnement enregistré non payé du " + formatSiteDate(settlement.startDate) + " au " + formatSiteDate(settlement.endDate) + "."
            : "Paiement enregistré pour l’abonnement du " + formatSiteDate(settlement.startDate) + " au " + formatSiteDate(settlement.endDate) + ".");
        } else if (operation === "collection" && task.kind === "cash" && task.row.periodId && period) {
          const result = await collectCash(org, key, task.row.periodId, period.amount, pin, periodQuote?.version, fields.priceChange, fields);
          if (!result.ok) {
            handleFailure(fields, result);
            return;
          }
          setReceipt(result.data);
          setSummary(undefined);
          setNotice(result.data.reversed ? "Ce paiement a déjà été annulé." : result.data.lateCash ? "Paiement enregistré dans la caisse restée ouverte après la fermeture." : "Paiement enregistré.");
        } else { return; }
        setLockedFields(null);
        setDone(true);
        markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId: org });
        router.refresh();
        onRecorded?.();
      } catch {
        maybeRecorded.current = true;
        setLockedFields(fields);
        setNotice(cashCodeCopy.uncertain);
      }
    });
  }

  const timeZone = period?.timeZone ?? (summary ? capabilities.siteTimeZones[summary.site.id.toLowerCase()] : undefined) ?? MOROCCO_TIME_ZONE;
  const ready = !done && !memberGone && (showCode || (decision.ready && (!!canCollectPeriod ||
    (task.kind === "renew" && !!plan && !!end && !!effectivePayment && (planChange === null || planChange.planActive) && (!insuranceChoice.selected || capabilities.canRenewWithCollect)) ||
    (task.kind === "settle" && !!settlement && !!effectivePayment && !importedSettlement))));
  const choiceReady = task.kind === "renew" ? !!plan && !!end : task.kind === "settle" ? !!settlement && !importedSettlement : false;
  const target = task.kind === "cash" ? task.row : null;
  const sendable = done && receipt && !receipt.reversed && !summary && period &&
    target?.membershipId && target.memberNumber && target.phone !== undefined
    ? { membershipId: target.membershipId, phone: target.phone, memberCode: target.memberCode, memberNumber: target.memberNumber, site: target.site, payment: receipt, period }
    : null;
  const title = showCode ? cashCodeCopy.title : task.kind === "renew" ? "Renouveler l’abonnement" :
    task.kind === "settle" ? "Enregistrer le règlement" :
    receipt ? "Reçu d’encaissement" : "Confirmer l’encaissement";
  const submitLabel = showCode ? cashCodeCopy.save : lockedFields ? "Vérifier le résultat" : !decision.ready ? "Compléter le nouveau prix" :
    task.kind === "renew" || task.kind === "settle"
      ? (extrasLabel ? extrasLabel
        : effectivePayment && displayTotal && task.kind === "renew" ? paymentSubmitLabel(effectivePayment, amountToPay, free)
        : effectivePayment && settlePrice && task.kind === "settle" ? paymentSubmitLabel(effectivePayment, amountToPay, settleFree)
          : "Choisir le paiement")
      : extrasLabel ?? "Confirmer les " + formatPrice(amountToPay);
  return <Dialog open onOpenChange={open => { if (!open && !pending && !lockedFields) close(); }}>
    <DialogContent onCloseAutoFocus={onCloseAutoFocus} lang="fr-MA" className="sm:max-w-md">
      <DialogHeader
        closeLabel={null}
        description={showCode ? cashCodeCopy.description :
          [task.row.name, memberReference(task.row), receipt?.site?.name ?? movedTo ?? task.row.site].filter(Boolean).join(" · ")}
        title={title}
      />
      {!showCode && task.kind === "cash" && period && <p className="mt-1 rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground tabular-nums">Espèces · <strong className="text-lg font-semibold text-foreground">{receipt ? formatMad(receipt.amount) : formatPrice(amountToPay)}</strong><br/>
        Du {formatSiteDate(period.from)} au {formatSiteDate(new Date(Date.parse(period.until + "T00:00:00Z") - 86400000).toISOString().slice(0,10))}</p>}
      {!showCode && canCollectPeriod && !done && <div className="px-4 pt-3"><QuoteLines paid={decision.paid} quote={periodQuote} />
        {period?.insuranceDue && task.kind === "cash" && period.memberId ? <p className="mt-2 text-sm">
          Assurance à régler séparément. Le montant de cet abonnement ne change pas.{" "}
          <Link href={`/dashboard/members/${period.memberId}?organization=${org}`} className="underline" prefetch={false}>Voir le membre</Link>
        </p> : null}
      </div>}
      {!showCode && task.kind === "settle" && settlement && <p className="mt-1 rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground tabular-nums">
        {formatPrice(summary ? priceFromMinor(summary.amountMinor) : amountToPay)} · du {formatSiteDate(settlement.startDate)} au {formatSiteDate(settlement.endDate)}
      </p>}
      {!showCode && task.kind === "settle" && settlement && !done && !importedSettlement && <div className="px-4 pt-3"><QuoteLines paid={decision.paid} quote={settlement.quote} /></div>}
      {!showCode && importedSettlement && <p className="mt-3 rounded-xl border border-border bg-muted px-4 py-3 text-sm text-muted-foreground" role="status">
        Abonnement repris de votre ancien fichier : aucun paiement n’est à enregistrer pour cette période.
      </p>}
      {!showCode && summary && <ReceiptSummaryCard className="my-3" operation={task.kind === "renew" ? "renewal" : "late-payment"} receipt={summary} timeZone={timeZone} />}
      {!showCode && receipt?.priceChange && !summary && <div className="px-4 pt-3"><QuoteLines paid={receipt.priceChange} /></div>}
      {!showCode && receipt?.insuranceAmountMinor && !summary && <p className="px-4 pt-3 text-sm">Assurance : <strong>{formatMad(receipt.insuranceAmountMinor)}</strong> · Abonnement : {formatMad((BigInt(receipt.amount) - BigInt(receipt.insuranceAmountMinor) - feesTotal(receipt.fees)).toString())}</p>}
      {!showCode && !summary && receipt?.fees?.map(fee => <p key={fee.id} className="px-4 pt-2 text-sm">{fee.name} · {fee.quantity} × {formatMad(fee.unitMinor)} = {formatMad(fee.amountMinor)}</p>)}
      {!showCode && receipt && !summary && <p className="my-3 break-all text-sm tabular-nums">Reçu {receipt.receiptNumber ?? receipt.id}<br/>{receipt.receivedAtText || formatSiteDateTime(receipt.receivedAt, timeZone)}</p>}
      {!showCode && sendable && <PrepareReceipt organizationId={org} membershipId={sendable.membershipId}
        onReady={membership => setSummary(collectionReceipt({ membership, target: sendable, payment: sendable.payment, period: sendable.period }))}
        onRefused={() => { accessRefused.current = true; }} />}
      {!showCode && capabilities.canReverse && receipt && !pending && <Button type="button" variant="outline" onClick={() => {
        onCorrect({ paymentId: receipt.id, amountMinor: receipt.amount, cancelled: receipt.reversed });
        close();
      }}>{receipt.reversed ? "Voir la correction" : "Corriger ce règlement"}</Button>}
      {!showCode && !lockedFields && !permissionDenied &&
        (recovery === "required" || (pinShown && !hasCashPin && !codeSaved)) &&
        <Button type="button" size="operational" variant="outline" disabled={pending} onClick={openCode}>{cashCodeCopy.recovery.configure}</Button>}
      {!showCode && permissionDenied && <div className="my-3 flex flex-col items-start gap-2">
        <Link prefetch={false} className={homeLinkClass} href="/dashboard">{cashCodeCopy.recovery.backHome}</Link>
      </div>}
      <form onSubmit={submit} className="mt-3 space-y-4">
        {showCode && !done && <>
          <label className="block space-y-1.5 text-sm font-medium"><span className="block">{cashCodeCopy.password}</span><Input className={operationalFieldClass} name="password" autoComplete="current-password" type="password" required /></label>
          <label className="block space-y-1.5 text-sm font-medium"><span className="block">{cashCodeCopy.code}</span><Input className={operationalFieldClass} name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="off" required /></label>
          <label className="block space-y-1.5 text-sm font-medium"><span className="block">{cashCodeCopy.confirmation}</span><Input className={operationalFieldClass} name="confirmation" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" required /></label>
        </>}
        {!showCode && task.kind === "renew" && options && !done && <>
          {options.isLate && <div className="rounded-lg border border-warning-border bg-warning/40 px-3 py-2 text-sm">
            <p>Expiré le {formatSiteDate(options.expiredOn ?? options.todayStart)} — commencer aujourd’hui ou le {formatSiteDate(options.contiguousStart)} ?</p>
            <Button type="button" variant="outline" disabled={frozen} className="mt-2" onClick={() =>
              setStart(current => current === options.todayStart ? options.contiguousStart : options.todayStart)}>
              {start === options.todayStart ? "Commencer le " + formatSiteDate(options.contiguousStart) : "Commencer aujourd’hui"}
            </Button>
          </div>}
          <label className="block space-y-1.5 text-sm font-medium"><span className="block">Formule</span><NativeSelect required value={planId} disabled={frozen} onChange={e => { setPlan(e.target.value); setPriceDraft(null); }}>
            <option value="">Choisir une formule</option>{options.plans.map(p => <option key={p.id} value={p.id}>{p.name} · {formatPrice(p.id.toLowerCase() === planId.toLowerCase() && planChange ? planChange.price : p.price)}</option>)}</NativeSelect></label>
          <label className="block space-y-1.5 text-sm font-medium"><span className="block">Date de début</span><Input className={operationalFieldClass} type="date" min={options.contiguousStart} required value={start} disabled={frozen} onChange={e=>setStart(e.target.value)} /></label>
          {plan && <OfferChoiceField canChangePrice={capabilities.canChangePrice} disabled={frozen} normalPrice={displayPrice} offer={offer} offers={offers} onPick={offerId => {
            pickOffer(offerId);
            setPriceDraft(null);
          }} />}
          {end && <QuoteLines paid={decision.paid} quote={renewalQuote} />}
          {end && <p>Montant : <strong>{formatPrice(amountToPay)}</strong> · Fin de validité le <strong>{formatSiteDate(end)}</strong></p>}
        </>}
        {!showCode && (task.kind === "renew" || task.kind === "cash") && !done && <InsuranceChoice choice={insuranceChoice} canCollect={task.kind === "cash" ? capabilities.canCollect : capabilities.canRenewWithCollect} disabled={frozen} />}
        {!showCode && task.kind === "renew" && options && !done && plan && <PaymentChoiceField canCollect={capabilities.canRenewWithCollect}
          disabled={frozen || (planChange !== null && !planChange.planActive)} free={free} onChange={setPayment} value={effectivePayment} />}
        {!showCode && task.kind === "settle" && settlement && !done && !importedSettlement && <PaymentChoiceField canCollect={capabilities.canSettleWithCollect}
          disabled={frozen} free={settleFree} onChange={setPayment} value={effectivePayment} />}
        {!showCode && priceOffered && <PriceChangeField disabled={frozen} draft={priceDraft} onChange={setPriceDraft} problem={decision.problem} />}
        {!showCode && choiceReady && debtNotice && !done && <p className="rounded-lg border border-warning-border bg-warning/40 px-3 py-2 text-sm text-warning-foreground" role="status">{debtNotice}</p>}
        {!showCode && task.kind === "renew" && changedMatch && !done && <MembershipChangedNotice change={changedMatch} total={displayTotal} movedTo={movedTo} offerOnly={onlyOffersChanged(changedMatch, plan)} />}
        {!showCode && quoteChange && !done && <QuoteChangedNotice change={quoteChange} movedTo={movedTo} />}
        {!showCode && ready && pinShown && !lockedFields && !permissionDenied && <label className="block space-y-1.5 text-sm font-medium"><span className="block">Code de caisse</span>
          <Input className={operationalFieldClass} ref={pinRef} name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="off" required /></label>}
        {!showCode && ready && pinShown && !lockedFields && !hasCashPin && !codeSaved && !permissionDenied &&
          <p className="text-sm text-muted-foreground">Aucun code de caisse n’est encore enregistré pour votre compte.</p>}
        <p className="text-sm empty:sr-only" role="status" aria-live="polite">{pending ? cashCodeCopy.saving : notice || (!showCode && !options && !period && !settlement ? "Chargement…" : "")}</p>
        <DialogActions>
          {codeMode && !done && <Button type="button" size="operational" variant="outline" disabled={pending} onClick={() => {
            setCodeMode(false); setRecovery(null); setNotice("");
          }}>{cashCodeCopy.cancel}</Button>}
          {!codeMode && <Button type="button" size="operational" variant="outline" disabled={pending || !!lockedFields} onClick={close}>{done || receipt ? cashCodeCopy.close : cashCodeCopy.cancel}</Button>}
          {!permissionDenied && (ready || showCode || ((task.kind === "renew" && options) || (task.kind === "settle" && settlement))) && !done &&
            <Button type="submit" size="operational" disabled={pending || !ready}>{submitLabel}</Button>}
        </DialogActions>
      </form>
    </DialogContent>
  </Dialog>;
}
