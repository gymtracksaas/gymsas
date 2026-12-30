"use client";

import { operationalFieldClass } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { focusWhenEnabled } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/select";
import { startTransition, useActionState, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DiscardChangesDialog, useSurroundingUnsavedChanges, useUnsavedChanges } from "@/components/unsaved-changes";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { lookupRegistrationReceiptAction, registerAndCollectAction, type RegisterCollectFormState } from "../actions";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { acknowledgeRegistrationAttempt, clearRejectedRegistrationAttempt, readRegistrationAttempt, saveRegistrationAttempt } from "../register-attempt";
import { memberDetailHref, memberListHref } from "../contracts";
import { EMPTY_MEMBER_PREFILL, type MemberPrefill } from "../../_lib/member-prefill";
import { authorizedChoice, cashCodeSetupResolved, REGISTRATION_INACCESSIBLE_MESSAGE, registerPinRequired, replayableRegistration, retryBlocked } from "../register-contract";
import type { RegistrationPlanOption } from "../register-options";
import { setConfirmedDuplicates } from "../possible-duplicates";
import { cashCodeCopy } from "../../deadlines/cash-code-copy";
import { CodeButton } from "../../deadlines/checkout-triggers";
import { useCheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { formatPrice, formatSiteDate, MOROCCO_TIME_ZONE } from "@/lib/format";
import { membershipWindow, receiptLabels, siteToday } from "../../deadlines/receipt";
import { PaymentChoiceField } from "../../_components/payment-choice";
import { FeeFieldsInput } from "../../_components/fee-choice";
import { extrasSubmitLabel, InsuranceChoice, useInsuranceChoice } from "../../_components/insurance-choice";
import { MembershipChangedNotice, QuoteLines } from "../../_components/quote-detail";
import { freePlanPaymentChoice, paymentSubmitLabel, priceFromMinor, type PaymentChoice } from "../../_lib/membership-payment";
import { OfferChoiceField, useOfferChoice } from "../../_components/offer-choice";
import { onlyOffersChanged } from "../../_lib/offers";
import { PriceChangeField } from "../../_components/price-change-field";
import { finalPrice, priceDecision, type PriceDraft } from "../../_lib/price-change";
import { withConfirmedChange } from "../../_lib/membership-creation";
import type { ReceiptSummary } from "../../deadlines/receipt";
import { useDialogDismiss } from "../../_components/dashboard-form-dialog";
import { DuplicateWarningPanel, useDuplicateWarning } from "./duplicate-warning";
import { RegistrationReceipt, formatRegisteredMemberLabel, RegistrationReceiptDialog, UnpaidRegistration } from "./registration-receipt-dialog";
import { MemberLimitDialog } from "./member-limit-dialog";

const LABEL = "block text-sm font-medium text-foreground";
const HINT = "mt-1 text-sm text-muted-foreground";

export type RegisterSite = { id: string; name: string; timezone: string };
export type RegisterAnotherStatus = "idle" | "loading" | "failed" | "denied";

const subscribeHydration = () => () => {};

export function RegisterCollectForm({
  attemptScope,
  organizationId,
  listHref,
  sites,
  plans,
  cashPinRequired,
  hasCashPin,
  canCollect,
  isOwner = false,
  anotherStatus,
  restarted,
  keptSiteId,
  onReceipt,
  onRegisterAnother,
  prefill = EMPTY_MEMBER_PREFILL,
}: {
  attemptScope: string;
  organizationId: string;
  listHref: string;
  sites: RegisterSite[];
  plans: RegistrationPlanOption[];
  cashPinRequired: boolean;
  hasCashPin: boolean;
  canCollect: boolean;
  isOwner?: boolean;
  anotherStatus: RegisterAnotherStatus;
  restarted: boolean;
  keptSiteId: string;
  onReceipt: (receipt: ReceiptSummary) => void;
  onRegisterAnother: (pinDemanded: boolean, siteId: string) => void;
  prefill?: MemberPrefill;
}) {
  const router = useRouter();
  const surrounding = useSurroundingUnsavedChanges();
  const own = useUnsavedChanges();
  const guard = surrounding ?? own;
  const { track, saved } = guard;
  const [freshKey, setFreshKey] = useState(() => crypto.randomUUID());
  const [limitDialogOpen, setLimitDialogOpen] = useState(false);
  const [storageFault, setStorageFault] = useState(false);
  const [acknowledgementFailed, setAcknowledgementFailed] = useState(false);
  const inFlight = useRef(false);
  const submittedKey = useRef<string | null>(null);
  const viewReceiptRef = useRef<HTMLButtonElement>(null);
  const restartingRef = useRef(false);
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  const recoveryKey = useMemo(() => {
    if (!hydrated) return undefined;
    try {
      return readRegistrationAttempt(window.sessionStorage, attemptScope);
    } catch {
      return undefined;
    }
  }, [hydrated, attemptScope]);
  const recovery = { ready: hydrated, key: recoveryKey };
  const attemptKey = recovery.key ?? freshKey;
  function clearConfirmedAttempt(key: string) {
    try {
      const storage = window.sessionStorage;
      if (readRegistrationAttempt(storage, attemptScope) === null ||
        acknowledgeRegistrationAttempt(storage, attemptScope, key)) return;
    } catch {
    }
    setAcknowledgementFailed(true);
  }
  const [attempt, setAttempt] = useState<FormData | null>(null);
  const [submittedTotal, setSubmittedTotal] = useState("");
  const [state, formAction, pending] = useActionState<RegisterCollectFormState, FormData>(async (previous, data) => {
    const next = await registerAndCollectAction(previous, data);
    const dataKey = data.get("idempotencyKey");
    const key = typeof dataKey === "string" && dataKey ? dataKey : submittedKey.current ?? attemptKey;
    if (next.receipt || next.unpaid) {
      clearConfirmedAttempt(key);
      markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
    }
    if (next.possibleDuplicates || next.membershipChanged || next.limitReached) setAttempt(null);
    if (next.limitReached) {
      setLimitDialogOpen(true);
      setFreshKey(crypto.randomUUID());
    }
    return withConfirmedChange(previous, next);
  }, { message: null });
  const warning = useDuplicateWarning(state);
  const [lastOutcome, setLastOutcome] = useState<"unknown" | "not-saved">();
  const outcome = state.outcomeUnknown ? "unknown" : state.possibleDuplicates || state.membershipChanged ? "not-saved" : lastOutcome;
  if (outcome !== lastOutcome) setLastOutcome(outcome);
  const recovering = outcome === "unknown" || (outcome === undefined && typeof recovery.key === "string");
  const storageReady = recovery.ready && recovery.key !== undefined && !storageFault;

  useEffect(() => {
    inFlight.current = false;
    if ((!state.message && !state.possibleDuplicates && !state.membershipChanged && !state.limitReached) || state.receipt || state.outcomeUnknown) return;
    try {
      clearRejectedRegistrationAttempt(window.sessionStorage, attemptScope, submittedKey.current ?? attemptKey, {
        priorOutcomeUnknown: recovering,
      });
    } catch {
    }
  }, [state, attemptScope, attemptKey, recovering]);
  const [retryPending, startRetry] = useTransition();
  const [lookupPending, startLookup] = useTransition();
  const [lookup, setLookup] = useState<{ key: string; result: Awaited<ReturnType<typeof lookupRegistrationReceiptAction>> }>();

  const initialSite = sites.length === 1 ? sites[0] : sites.find((site) => site.id === keptSiteId);
  const startsWithSite = initialSite !== undefined;
  const [draft, setDraft] = useState(() => ({
    siteId: initialSite?.id ?? "",
    fullName: prefill.fullName,
    phone: prefill.phone,
    email: "",
    planId: "",
    startDate: initialSite ? siteToday(initialSite.timezone) : "",
  }));
  const update = (key: keyof typeof draft) => (event: { target: { value: string } }) => {
    if (key === "fullName" || key === "phone") warning.forget();
    setDraft((current) => ({ ...current, [key]: event.target.value }));
  };
  const updateSite = (event: { target: { value: string } }) => {
    warning.forget();
    const site = sites.find((item) => item.id === event.target.value);
    setDraft((current) => ({ ...current, siteId: event.target.value, startDate: siteToday(site?.timezone ?? "") }));
  };
  const [payment, setPayment] = useState<PaymentChoice | null>(null);
  const [priceDraft, setPriceDraft] = useState<PriceDraft | null>(null);

  const siteId = authorizedChoice(draft.siteId, sites);
  const planId = authorizedChoice(draft.planId, plans);
  const plan = plans.find((item) => item.id === planId);
  const planChange = state.confirmedChange?.planId.toLowerCase() === planId.toLowerCase() ? state.confirmedChange : null;
  const changed = planChange?.startDate === draft.startDate ? planChange : null;
  const displayPrice = planChange?.price ?? plan?.price ?? "";
  const { offer, offers, pickOffer, quote } = useOfferChoice({ change: planChange, plan });
  const displayTotal = quote ? priceFromMinor(quote.totalMinor) : displayPrice;
  const free = displayPrice === "0.00";
  const effectivePayment = free ? freePlanPaymentChoice(canCollect) : payment;
  const selectedSite = sites.find((item) => item.id === siteId);
  const preview = plan && draft.startDate ? membershipWindow(draft.startDate, plan.durationMonths) : null;
  const displayEnd = changed?.endDate ?? preview?.endDate ?? "";
  const previewToday = siteToday(selectedSite?.timezone ?? MOROCCO_TIME_ZONE);
  const previewRenewalFrom = preview && preview.renewalFrom && previewToday && preview.renewalFrom >= previewToday ? preview.renewalFrom : "";
  const workspace = useCheckoutWorkspace();
  const priceOffered = Boolean(plan) && (workspace?.canChangePrice === true || priceDraft !== null) && effectivePayment === "cash" && !free && !offer;
  const decision = priceDecision(priceOffered ? priceDraft : null, displayPrice);
  const amountToPay = finalPrice(decision, displayTotal);
  const insuranceChoice = useInsuranceChoice(changed?.insuranceConfirmation, { payment: effectivePayment, amount: amountToPay, offerId: offer?.id }, changed?.feeConfirmation);
  const extrasLabel = extrasSubmitLabel(insuranceChoice);
  const codeSavedVersion = workspace?.codeSavedVersion ?? 0;
  const effectiveHasCashPin = workspace?.hasCashPin ?? hasCashPin;
  const [requiredStamp, setRequiredStamp] = useState<{ state: RegisterCollectFormState; version: number } | null>(null);
  if (state.recovery === "required" && requiredStamp?.state !== state) {
    setRequiredStamp({ state, version: codeSavedVersion });
  }
  const setupResolved = cashCodeSetupResolved({
    recovery: state.recovery,
    codeSavedVersion,
    requiredVersion: requiredStamp?.state === state ? requiredStamp.version : null,
  });
  const activeRecovery = setupResolved ? undefined : state.recovery;
  const [pinDemanded, setPinDemanded] = useState(false);
  if (!pinDemanded && (state.code === "CASH_CODE_REQUIRED" || state.code === "CASH_CODE_INVALID" || state.code === "CASH_CODE_LOCKED")) {
    setPinDemanded(true);
  }
  const pinRequired = (insuranceChoice.selected && (cashPinRequired || pinDemanded)) || (effectivePayment === "cash" && registerPinRequired({
    cashPinRequired: cashPinRequired || pinDemanded,
    recoveryCode: state.code,
    recovery: activeRecovery,
    planPrice: displayPrice || null,
    payment: effectivePayment,
  }));
  const setupNeeded = pinRequired && (!effectiveHasCashPin || activeRecovery === "required");
  const submittedAt = useRef<number | null>(null);
  useEffect(() => {
    if (state.receipt && submittedAt.current !== null) {
      const start = submittedAt.current;
      submittedAt.current = null;
      const name = "gymtrack.registration.receipt";
      try {
        performance.clearMeasures(name);
        performance.measure(name, { start });
      } catch {
        return;
      }
    }
  }, [state.receipt]);
  const pinRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (activeRecovery !== "invalid" && !setupResolved) return;
    return focusWhenEnabled(pinRef.current);
  }, [activeRecovery, setupResolved]);
  const retryDisabled = retryBlocked({ pending, retryPending, attemptCaptured: attempt !== null });
  const lookupResult = lookup?.key === attemptKey ? lookup.result : undefined;
  const receipt = state.receipt ?? (lookupResult?.status === "found" ? lookupResult.receipt : undefined);
  const unpaid = receipt ? undefined : state.unpaid;
  const done = Boolean(receipt || unpaid);
  const unresolved = !done && Boolean(state.outcomeUnknown);
  const memberId = receipt?.member.id ?? state.memberId;

  const dismiss = useDialogDismiss();
  const [openedForReceipt, setOpenedForReceipt] = useState<ReceiptSummary | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  if (receipt && openedForReceipt !== receipt) {
    setOpenedForReceipt(receipt);
    setReceiptOpen(true);
  }

  useEffect(() => {
    if (anotherStatus === "failed" || anotherStatus === "denied") restartingRef.current = false;
  }, [anotherStatus]);

  useEffect(() => {
    if (restarted) document.getElementById(startsWithSite ? "register-fullName" : "register-site")?.focus();
  }, [restarted, startsWithSite]);
  const reportReceipt = useEffectEvent(onReceipt);
  useEffect(() => {
    if (!receipt && !state.unpaid) return;
    saved();
    if (receipt) reportReceipt(receipt);
  }, [receipt, saved, state.unpaid]);

  function acknowledgeReceipt(): boolean {
    try {
      const key = submittedKey.current ?? attemptKey;
      if (readRegistrationAttempt(window.sessionStorage, attemptScope) === null ||
        acknowledgeRegistrationAttempt(window.sessionStorage, attemptScope, key)) return true;
    } catch {
    }
    setAcknowledgementFailed(true);
    return false;
  }

  function handleRegisterAnother() {
    if (!acknowledgeReceipt()) return;
    restartingRef.current = true;
    onRegisterAnother(pinDemanded, receipt?.site.id ?? state.unpaid?.membership.siteId ?? siteId);
  }

  function checkPreviousRegistration() {
    if (done || pending || retryPending || lookupPending || inFlight.current) return;
    inFlight.current = true;
    startLookup(async () => {
      try {
        const result = await lookupRegistrationReceiptAction(organizationId, attemptKey,
          Object.fromEntries(sites.map((site) => [site.id, site.timezone])));
        if (result.status === "found") {
          clearConfirmedAttempt(attemptKey);
          markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
        }
        setLookup({ key: attemptKey, result });
      } catch {
        setLookup({ key: attemptKey, result: { status: "unavailable" } });
      } finally {
        inFlight.current = false;
      }
    });
  }

  function claimAttempt(key = attemptKey) {
    if (!storageReady || inFlight.current) return false;
    inFlight.current = true;
    try {
      if (saveRegistrationAttempt(window.sessionStorage, attemptScope, key)) return true;
    } catch {
    }
    inFlight.current = false;
    setStorageFault(true);
    return false;
  }

  function send(form: HTMLFormElement, confirmedIds: readonly string[]) {
    if (pending || retryPending || lookupPending || unresolved || done || !claimAttempt(attemptKey)) return;
    const data = new FormData(form);
    data.set("idempotencyKey", attemptKey);
    setConfirmedDuplicates(data, confirmedIds);
    submittedKey.current = attemptKey;
    if (pinRef.current) pinRef.current.value = "";
    submittedAt.current = performance.now();
    setAttempt(replayableRegistration(data));
    setSubmittedTotal(displayTotal);
    startTransition(() => formAction(data));
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (warning.duplicates) return;
    send(event.currentTarget, warning.confirmedIds);
  };

  if (done) {
    const registerAnotherButton = (
      <Button disabled={anotherStatus === "loading"} onClick={handleRegisterAnother} size="operational" type="button" variant="outline">
        {anotherStatus === "loading" ? "Préparation…" : "Inscrire un autre membre"}
      </Button>
    );
    const memberRecordLink = memberId ? (
      <Button asChild size="operational" variant="outline">
        <Link
          href={memberDetailHref(memberId, organizationId)}
          onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            if (!acknowledgeReceipt()) event.preventDefault();
          }}
          onNavigate={(event) => {
            if (dismiss) return;
            event.preventDefault();
            window.location.assign(memberDetailHref(memberId, organizationId));
          }}
          prefetch={false}
          replace={dismiss !== null}
          scroll={false}
        >
          Voir le membre
        </Link>
      </Button>
    ) : null;
    const confirmationAlerts = (anotherStatus === "failed" || anotherStatus === "denied" || acknowledgementFailed) ? (
      <>
        {anotherStatus === "failed" ? <p className="text-sm text-danger-foreground" role="alert">Les formules n’ont pas pu être actualisées. Réessayez.</p> : null}
        {anotherStatus === "denied" ? <p className="text-sm text-danger-foreground" role="alert">Votre accès ne permet plus l’inscription. Rechargez la page.</p> : null}
        {acknowledgementFailed ? <p className="text-sm text-danger-foreground" role="alert">L’inscription est confirmée, mais la reprise enregistrée sur cet appareil n’a pas pu être effacée. Réessayez.</p> : null}
      </>
    ) : null;

    if (unpaid) {
      return <UnpaidRegistration
        actions={<>
          {dismiss ? <Button onClick={dismiss} size="operational" type="button">Fermer</Button> : null}
          {registerAnotherButton}
          {memberRecordLink}
        </>}
        alerts={confirmationAlerts}
        endDate={unpaid.membership.endDate}
        memberName={draft.fullName.trim()}
        planName={changed?.planName ?? plan?.name ?? ""}
        price={submittedTotal || unpaid.price}
        siteName={sites.find((site) => site.id === unpaid.membership.siteId)?.name ?? ""}
        startDate={unpaid.membership.startDate}
      />;
    }

    if (receipt) {
      const memberLabel = formatRegisteredMemberLabel(receipt);
      const timeZone = sites.find((site) => site.id === receipt.site.id)?.timezone ?? MOROCCO_TIME_ZONE;

      if (dismiss) {
        return <RegistrationReceipt
          receipt={receipt}
          timeZone={timeZone}
          alerts={confirmationAlerts}
          actions={<>
            <Button onClick={dismiss} size="operational" type="button">Fermer</Button>
            {registerAnotherButton}
            {memberRecordLink}
          </>}
        />;
      }

      return (
        <>
          <section aria-label="Inscription confirmée" className="space-y-4">
            <p className="text-base font-semibold text-foreground break-words" role="status">
              Membre inscrit : {memberLabel}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <Button onClick={() => setReceiptOpen(true)} ref={viewReceiptRef} size="operational" type="button">
                Voir le reçu
              </Button>
              {registerAnotherButton}
              {memberRecordLink}
            </div>
            {confirmationAlerts ? <div className="space-y-2">{confirmationAlerts}</div> : null}
          </section>

          <RegistrationReceiptDialog
            actions={(
              <>
                {registerAnotherButton}
                {memberRecordLink}
              </>
            )}
            alerts={confirmationAlerts}
            onOpenChange={setReceiptOpen}
            onReturnFocus={() => {
              if (!restartingRef.current) viewReceiptRef.current?.focus();
            }}
            open={receiptOpen}
            receipt={receipt}
            timeZone={timeZone}
          />
        </>
      );
    }
  }

  const pinField = pinRequired ? (
    <div>
      <label className={LABEL} htmlFor="register-pin">Code de caisse (4 chiffres)</label>
      <p className={HINT} id="register-pin-hint">
        {effectiveHasCashPin && activeRecovery !== "required"
          ? "Votre code de caisse personnel confirme cet encaissement."
          : `L’encaissement d’une formule payante demande votre code de caisse personnel. Choisissez « ${cashCodeCopy.title} » avant de confirmer.`}
      </p>
      {setupNeeded ? <CodeButton /> : null}
      <input aria-describedby="register-pin-hint" autoComplete="off" className={`mt-1.5 ${operationalFieldClass}`} id="register-pin" inputMode="numeric" maxLength={4} minLength={4} name="pin" pattern="[0-9]{4}" ref={pinRef} required type="password" />
    </div>
  ) : null;

  return (
    <>
    <h1 className="mb-4 text-2xl font-semibold tracking-tight break-words sm:text-3xl">
      Nouveau membre et encaissement
    </h1>
    <form
      ref={track}
      method="post"
      onSubmit={submit}
      aria-busy={pending || retryPending || lookupPending}
      className="space-y-4"
    >
      <input name="organizationId" type="hidden" value={organizationId} />
      <input name="idempotencyKey" type="hidden" value={hydrated && recovery.ready ? attemptKey : ""} />
      {sites.map((site) => <input key={site.id} name={`siteTimeZone:${site.id}`} type="hidden" value={site.timezone} />)}
      {recovering ? (
        <p className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground" role="status">
          Une inscription précédente n’est pas encore confirmée. Saisissez de nouveau les mêmes informations et votre code de caisse pour la reprendre. N’encaissez pas de nouveau.
        </p>
      ) : null}
      {storageFault || (recovery.ready && recovery.key === undefined) ? (
        <p className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground" role="alert">
          L’inscription est suspendue, car ce navigateur ne peut pas protéger une nouvelle tentative. Rechargez la page avec le stockage de session activé. Si un encaissement a déjà été envoyé, vérifiez la fiche du membre avant d’encaisser de nouveau.
        </p>
      ) : null}
      {unresolved ? (
        <p aria-live="polite" className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground" role="status">
          {state.message}
        </p>
      ) : null}
      {recovering ? (
        <div className="space-y-2">
          <Button disabled={pending || retryPending || lookupPending} onClick={checkPreviousRegistration} size="operational" type="button">
            {lookupPending ? "Vérification…" : "Vérifier l’inscription"}
          </Button>
          {lookupResult?.status === "unconfirmed" ? <p role="status">Aucun reçu n’est encore confirmé. N’encaissez pas de nouveau tant que cette tentative n’est pas confirmée.</p> : null}
          {lookupResult?.status === "inaccessible" ? <p role="alert">{REGISTRATION_INACCESSIBLE_MESSAGE}</p> : null}
          {lookupResult?.status === "unavailable" ? <p role="alert">Le reçu n’a pas pu être vérifié. Rien n’a été effacé. Réessayez.</p> : null}
        </div>
      ) : null}
      <fieldset className="space-y-4 disabled:opacity-70" disabled={pending || lookupPending || unresolved}>
        {sites.length === 1 ? (
          <p className="text-sm text-muted-foreground break-words">
            Site · <strong className="font-medium text-foreground">{selectedSite?.name}</strong>
            <input id="register-site" name="siteId" type="hidden" value={siteId} />
          </p>
        ) : <div>
          <label className={LABEL} htmlFor="register-site">Site</label>
          <NativeSelect className={`mt-1.5 ${operationalFieldClass}`} id="register-site" name="siteId" onChange={updateSite} required value={siteId}>
            <option disabled value="">Choisir un site autorisé</option>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </NativeSelect>
        </div>}
        <div>
          <label className={LABEL} htmlFor="register-fullName">Nom complet</label>
          <input autoComplete="name" className={`mt-1.5 ${operationalFieldClass}`} id="register-fullName" maxLength={200} name="fullName" onChange={update("fullName")} required value={draft.fullName} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={LABEL} htmlFor="register-phone">Téléphone</label>
          <p className={HINT} id="register-phone-hint">Facultatif · Maroc, ou + et l’indicatif du pays</p>
          <input aria-describedby="register-phone-hint" autoComplete="tel" className={`mt-1.5 ${operationalFieldClass}`} id="register-phone" inputMode="tel" placeholder="0612345678" name="phone" onChange={update("phone")} type="tel" value={draft.phone} />
        </div>
        <div>
          <label className={LABEL} htmlFor="register-email">E-mail</label>
          <p className={HINT} id="register-email-hint">Facultatif</p>
          <input aria-describedby="register-email-hint" autoComplete="email" className={`mt-1.5 ${operationalFieldClass}`} id="register-email" maxLength={255} name="email" onChange={update("email")} type="email" value={draft.email} />
        </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={LABEL} htmlFor="register-plan">Formule</label>
          <NativeSelect className={`mt-1.5 ${operationalFieldClass}`} id="register-plan" name="planId" onChange={(event) => { update("planId")(event); setPriceDraft(null); }} required value={planId}>
            <option disabled value="">Choisir une formule</option>
            {plans.map((item) => <option key={item.id} value={item.id}>{item.name} · {formatPrice(item.price)}</option>)}
          </NativeSelect>
        </div>
        <div>
          <label className={LABEL} htmlFor="register-startDate">Date de début</label>
          <input className={`mt-1.5 ${operationalFieldClass}`} id="register-startDate" name="startDate" onChange={update("startDate")} required type="date" value={draft.startDate} />
        </div>
        </div>
        <input name="price" type="hidden" value={displayPrice} />
        <input name="endDate" type="hidden" value={displayEnd} />
        <input name="quoteVersion" type="hidden" value={quote?.version ?? ""} />
        <input name="includeInsurance" type="hidden" value={String(insuranceChoice.fields.includeInsurance)} />
        <input name="insuranceVersion" type="hidden" value={insuranceChoice.fields.insuranceVersion ?? ""} />
        <FeeFieldsInput fields={insuranceChoice.fee.fields} />
        <input name="offerId" type="hidden" value={offer?.id ?? ""} />
        {plan ? <OfferChoiceField canChangePrice={workspace?.canChangePrice === true} normalPrice={displayPrice} offer={offer} offers={offers} onPick={(offerId) => {
          pickOffer(offerId);
          setPriceDraft(null);
        }} /> : null}
        {displayEnd ? (
          <div aria-live="polite" className="rounded-xl border border-border bg-background px-4 py-3 text-sm tabular-nums" data-testid="register-preview">
            <p>{receiptLabels.membershipEnds} : <strong>{formatSiteDate(displayEnd)}</strong></p>
            {previewRenewalFrom && !changed ? <p>{receiptLabels.renewalFrom} : <strong>{formatSiteDate(previewRenewalFrom)}</strong></p> : null}
            <QuoteLines paid={decision.paid} quote={quote} />
            <p>Montant : <strong>{displayTotal ? formatPrice(amountToPay) : ""}{free ? " (Formule gratuite)" : ""}</strong></p>
          </div>
        ) : null}
        {changed && state.membershipChanged ? (
          <MembershipChangedNotice change={changed} total={displayTotal} offerOnly={onlyOffersChanged(changed, plan)} />
        ) : null}
        <InsuranceChoice choice={insuranceChoice} canCollect={canCollect} disabled={pending || lookupPending || unresolved} />
        {plan ? <PaymentChoiceField canCollect={canCollect} disabled={pending || lookupPending || unresolved} free={free} onChange={setPayment} value={effectivePayment} /> : null}
        {priceOffered ? <PriceChangeField disabled={pending || lookupPending || unresolved} draft={priceDraft} onChange={setPriceDraft} problem={decision.problem} /> : null}
        {warning.duplicates ? (
          <DuplicateWarningPanel
            duplicates={warning.duplicates}
            onCreate={(form) => send(form, warning.confirm())}
            onEdit={warning.forget}
            onOpenProfile={(href) => guard.run(() => window.location.assign(href))}
            organizationId={organizationId}
            pending={pending}
          >
            {pinField}
          </DuplicateWarningPanel>
        ) : pinField}
        {state.message && !unresolved && !setupResolved ? (
          <p aria-live="polite" className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground" role="alert">{state.message}</p>
        ) : null}
      </fieldset>
      <div className={dismiss ? "sticky -bottom-5 z-10 -mx-5 -mb-5 flex flex-col-reverse items-center justify-end gap-2 border-t bg-card px-5 py-3 pb-[max(.75rem,env(safe-area-inset-bottom))] sm:-bottom-6 sm:-mx-6 sm:-mb-6 sm:flex-row sm:gap-5 sm:px-6" : "flex flex-col-reverse items-center gap-2 sm:flex-row sm:justify-end sm:gap-5"}>
        <Link
          className="inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
          href={listHref}
          onNavigate={(event) => {
            if (dismiss) {
              event.preventDefault();
              dismiss();
            } else if (guard.isChanged()) {
              event.preventDefault();
              guard.run(() => router.push(listHref));
            }
          }}
          prefetch={false}
        >
          Annuler
        </Link>

        {warning.duplicates ? null : <Button variant="unstyled" className={FORM_SUBMIT_CLASS + " sm:w-auto"} disabled={!hydrated || !storageReady || pending || retryPending || lookupPending || unresolved || !plan || !effectivePayment || !decision.ready || planChange?.planActive === false || (insuranceChoice.selected && !canCollect)} type="submit">
          {pending ? "Enregistrement…" : recovering ? "Reprendre l’inscription précédente" : !decision.ready ? "Compléter le nouveau prix" : extrasLabel ? extrasLabel : effectivePayment && displayTotal ? paymentSubmitLabel(effectivePayment, amountToPay, free) : "Choisir le paiement"}
        </Button>}
      </div>
      {unresolved && attempt ? (
        <div className="flex flex-wrap gap-3">
          <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={retryDisabled || lookupPending || !storageReady} onClick={() => {
            const dataKey = attempt.get("idempotencyKey");
            const retryKey = typeof dataKey === "string" && dataKey ? dataKey : submittedKey.current ?? attemptKey;
            if (retryDisabled || lookupPending || !claimAttempt(retryKey)) return;
            attempt.set("idempotencyKey", retryKey);
            submittedKey.current = retryKey;
            submittedAt.current = performance.now();
            startRetry(() => formAction(attempt));
          }} type="button">{attempt.get("payment") === "later" ? "Réessayer la même inscription" : "Réessayer le même encaissement"}</Button>
          <Link
            className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline"
            href={memberListHref(organizationId)}
            onNavigate={(event) => {
              if (guard.isChanged()) {
                event.preventDefault();
                guard.run(() => router.push(memberListHref(organizationId)));
              }
            }}
            prefetch={false}
          >
            Vérifier la liste des membres
          </Link>
        </div>
      ) : null}
    </form>
    <MemberLimitDialog
      open={limitDialogOpen}
      organizationId={organizationId}
      siteId={draft.siteId || undefined}
      isOwner={isOwner}
      onClose={() => setLimitDialogOpen(false)}
    />
    {surrounding ? null : <DiscardChangesDialog guard={own} />}
    </>
  );
}
