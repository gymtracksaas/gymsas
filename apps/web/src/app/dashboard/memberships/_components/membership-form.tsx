"use client";

import { useDialogAction } from "../../_components/form-outcome";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { useActionState, useEffect, useState, type ChangeEvent } from "react";
import { useFormStatus } from "react-dom";
import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import { formatPrice, formatSiteDate } from "@/lib/format";
import Link from "next/link";
import type { MembershipFormAction, MembershipFormState } from "../actions";
import { confirmedChangeFor } from "../confirmation";
import type { Membership } from "../contracts";
import { membershipStatusLabel } from "../status-label";
import { MemberCombobox } from "./member-combobox";
import { PaymentChoiceField } from "../../_components/payment-choice";
import { CodeButton } from "../../deadlines/checkout-triggers";
import { useCheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { membershipWindow } from "../../deadlines/receipt";
import { FeeFieldsInput } from "../../_components/fee-choice";
import { extrasSubmitLabel, InsuranceChoice, useInsuranceChoice } from "../../_components/insurance-choice";
import { MembershipChangedNotice, QuoteLines } from "../../_components/quote-detail";
import { freePlanPaymentChoice, paymentSubmitLabel, priceFromMinor, type PaymentChoice } from "../../_lib/membership-payment";
import { OfferChoiceField, useOfferChoice } from "../../_components/offer-choice";
import { PriceChangeField } from "../../_components/price-change-field";
import { finalPrice, priceDecision, type PriceDraft } from "../../_lib/price-change";
import { onlyOffersChanged, type PlanOffer } from "../../_lib/offers";
import type { Quote } from "../../_lib/quote";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { loadMemberOffers, type MemberOffersResult } from "../member-offers";

const INPUT = "mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm";
const STATUSES = ["active", "expired", "cancelled", "suspended"] as const;

function useAvailableChoice(options: ReadonlyArray<{ id: string }> | undefined, initial = "") {
  const [value, setValue] = useState(initial);
  if (value && !options?.some((option) => option.id === value)) setValue("");
  return { value, onChange: (event: ChangeEvent<HTMLSelectElement>) => setValue(event.target.value) };
}

function useMemberOffers(organizationId: string, memberId: string) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; result: MemberOffersResult } | null>(null);
  const key = memberId ? `${organizationId}:${memberId}:${attempt}` : "";
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const finish = (result: MemberOffersResult) => { if (!cancelled) setLoaded({ key, result }); };
    void loadMemberOffers(organizationId, memberId, currentSessionRevision()).then(finish, () => finish({ ok: false }));
    return () => { cancelled = true; };
  }, [key, memberId, organizationId]);
  const result = loaded?.key === key ? loaded.result : null;
  return {
    offers: result?.ok ? result.offers : undefined,
    loading: Boolean(key) && !result,
    failed: result?.ok === false,
    retry: () => setAttempt((current) => current + 1),
  };
}

function Submit({ disabled, label }: { disabled?: boolean; label: string }) {
  const { pending } = useFormStatus();
  return <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={pending || disabled} type="submit">{pending ? "Enregistrement…" : label}</Button>;
}

export function MembershipForm({ action, organizationId, siteId, sites, memberPicker, plans, membership, selectedMember, agreementLocked, canCollect = false, cashPinRequired = false, debtNotice = null }: {
  action: MembershipFormAction;
  organizationId: string;
  siteId?: string;
  sites?: Array<{ id: string; name: string }>;
  memberPicker?: boolean;
  plans: Array<{ id: string; name: string; price: string; currency: string; durationMonths: number; isActive: boolean; quote?: Quote; offers?: PlanOffer[] }>;
  membership?: Membership;
  selectedMember?: { id: string; name: string };
  agreementLocked?: boolean;
  canCollect?: boolean;
  cashPinRequired?: boolean;
  debtNotice?: string | null;
}) {
  const editing = Boolean(membership);
  const submitAction = useDialogAction(action, editing ? "Abonnement mis à jour" : { title: "Abonnement créé", another: "Créer un autre abonnement", view: "Voir l’abonnement" });
  const [state, formAction] = useActionState(submitAction, { message: null });
  const planChoice = useAvailableChoice(plans, membership?.planId);
  const track = useSurroundingUnsavedChanges()?.track;
  const workspace = useCheckoutWorkspace();
  const [key] = useState(() => crypto.randomUUID());
  const planId = planChoice.value;
  const [memberId, setMemberId] = useState(selectedMember?.id ?? "");
  const [startDate, setStartDate] = useState(membership?.startDate ?? "");
  const [endDate, setEndDate] = useState(membership?.endDate ?? "");
  const [status, setStatus] = useState(membership?.status ?? "active");
  const [payment, setPayment] = useState<PaymentChoice | null>(null);
  const [priceDraft, setPriceDraft] = useState<PriceDraft | null>(null);
  const [pinDemanded, setPinDemanded] = useState(false);
  if (state.code === "CASH_CODE_REQUIRED" || state.code === "CASH_CODE_INVALID" || state.code === "CASH_CODE_LOCKED") {
    if (!pinDemanded) setPinDemanded(true);
  }

  const chosenPlan = plans.find((plan) => plan.id.toLowerCase() === planId.toLowerCase());
  const locked = Boolean(state.unresolved);
  const memberChange = confirmedChangeFor(state, memberId);
  const samePlanChange = memberChange?.planId.toLowerCase() === planId.toLowerCase() ? memberChange : null;
  const changed = samePlanChange?.startDate === startDate ? samePlanChange : null;
  const displayPrice = editing ? (chosenPlan?.price ?? "") : (samePlanChange?.price ?? chosenPlan?.price ?? "");
  const shownEndDate = editing ? endDate : changed?.endDate ?? (chosenPlan && startDate ? membershipWindow(startDate, chosenPlan.durationMonths).endDate ?? "" : "");
  const memberOffers = useMemberOffers(organizationId, memberPicker ? memberId : "");
  const offeredPlan = chosenPlan && { ...chosenPlan, offers: memberOffers.offers?.[chosenPlan.id.toLowerCase()] ?? chosenPlan.offers };
  const { offer, offers, pickOffer, quote } = useOfferChoice({ change: samePlanChange, holder: memberId, plan: offeredPlan });
  const displayTotal = quote ? priceFromMinor(quote.totalMinor) : displayPrice;
  const currentSiteId = memberChange?.siteId ?? siteId;
  const siteName = sites?.find((site) => site.id === currentSiteId)?.name;
  const free = displayPrice === "0.00";
  const effectivePayment = free ? freePlanPaymentChoice(canCollect) : payment;
  const priceOffered = !editing && Boolean(chosenPlan) && (workspace?.canChangePrice === true || priceDraft !== null) && effectivePayment === "cash" && !free && !offer;
  const decision = priceDecision(priceOffered ? priceDraft : null, displayPrice);
  const amountToPay = finalPrice(decision, displayTotal);
  const insuranceChoice = useInsuranceChoice(changed?.insuranceConfirmation, { payment: effectivePayment, amount: amountToPay, offerId: offer?.id }, changed?.feeConfirmation);
  const extrasLabel = extrasSubmitLabel(insuranceChoice);
  const pinShown = !editing && (insuranceChoice.selected || (effectivePayment === "cash" && !free)) && (cashPinRequired || pinDemanded);
  const complete = editing || (Boolean(chosenPlan) && Boolean(startDate) && Boolean(shownEndDate) && Boolean(effectivePayment) && decision.ready);
  const ready = complete && samePlanChange?.planActive !== false && !memberOffers.loading && (!insuranceChoice.selected || canCollect);
  const submitLabel = editing ? "Enregistrer l’abonnement"
    : locked ? "Vérifier le résultat"
    : extrasLabel ? extrasLabel
    : complete && effectivePayment && displayTotal ? paymentSubmitLabel(effectivePayment, amountToPay, free)
    : decision.ready ? "Choisir le paiement" : "Compléter le nouveau prix";
  return <form ref={track} action={formAction} className="space-y-5">
    {state.message && !state.outcomeUnknown ? <p aria-live="polite" className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground" role="alert">{state.message}</p> : null}
    {state.outcomeUnknown ? <p aria-live="polite" className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground" role="status">{state.message} {editing ? "Vérifiez l’abonnement avant de réessayer." : "Réessayez avec les mêmes informations pour vérifier le résultat."}</p> : null}
    <fieldset className="space-y-5" disabled={editing && Boolean(state.outcomeUnknown)}>
    <input name="organizationId" type="hidden" value={organizationId} />
    {editing ? null : <input name="idempotencyKey" type="hidden" value={key} />}
    {selectedMember ? <div><input name="memberId" type="hidden" value={selectedMember.id} /><p className="text-sm text-foreground">Membre : {selectedMember.name}</p></div> : null}
    {membership ? <input name="membershipId" type="hidden" value={membership.id} /> : <input name="siteId" type="hidden" value={currentSiteId ?? ""} />}
    <fieldset className="space-y-5" disabled={locked}>
    {!membership && siteId && sites ? <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-foreground/80">Site : {siteName ?? "Site autorisé"}.</p> : null}
    {!membership && memberPicker && siteId ? <MemberCombobox key={`${organizationId}:${siteId}`} organizationId={organizationId} siteId={siteId} value={memberId} onValueChange={(value) => setMemberId(value ?? "")} /> : null}
    {debtNotice ? <p className="rounded-lg border border-warning-border bg-warning/40 px-4 py-3 text-sm text-warning-foreground" role="status">{debtNotice}</p> : null}
    {editing && agreementLocked && membership ? <div><input name="planId" type="hidden" value={membership.planId} /><p className="text-sm text-foreground">Formule : {plans.find((plan) => plan.id.toLowerCase() === membership.planId.toLowerCase())?.name ?? "Formule actuelle"}</p></div> :
      <div><label className="block text-sm font-medium text-foreground" htmlFor="planId">Formule</label><NativeSelect className={INPUT} {...planChoice} onChange={(event: ChangeEvent<HTMLSelectElement>) => { planChoice.onChange(event); setPriceDraft(null); }} id="planId" name="planId" required><option disabled value="">Choisir une formule</option>{plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {formatPrice(plan.price, plan.currency)}{plan.isActive ? "" : " · inactive"}</option>)}</NativeSelect></div>}
    <div><label className="block text-sm font-medium text-foreground" htmlFor="startDate">Date de début</label><input className={INPUT} id="startDate" name="startDate" onChange={(event: ChangeEvent<HTMLInputElement>) => setStartDate(event.target.value)} readOnly={Boolean(agreementLocked)} required type="date" value={startDate} /></div>
    {memberOffers.loading ? <p className="text-sm text-muted-foreground" role="status">Recherche des promotions…</p> : null}
    {memberOffers.failed ? <div className="space-y-2" role="alert">
      <p className="text-sm text-danger-foreground">Les promotions n’ont pas pu être chargées. Sans elles, le prix normal s’applique.</p>
      <Button onClick={memberOffers.retry} size="operational" type="button" variant="outline">Réessayer</Button>
    </div> : null}
    {editing || !chosenPlan ? null : <OfferChoiceField canChangePrice={workspace?.canChangePrice === true} normalPrice={displayPrice} offer={offer} offers={offers} onPick={(offerId) => {
      pickOffer(offerId);
      setPriceDraft(null);
    }} />}
    {editing ? <div><label className="block text-sm font-medium text-foreground" htmlFor="endDate">Date de fin</label><input className={INPUT} id="endDate" name="endDate" onChange={(event: ChangeEvent<HTMLInputElement>) => setEndDate(event.target.value)} readOnly={Boolean(agreementLocked)} required type="date" value={endDate} /></div>
      : <div className="rounded-xl border border-border bg-background px-4 py-3 text-sm tabular-nums" data-testid="membership-preview">
        <input name="endDate" type="hidden" value={shownEndDate} />
        <input name="price" type="hidden" value={displayPrice} />
        <input name="quoteVersion" type="hidden" value={quote?.version ?? ""} />
        <input name="includeInsurance" type="hidden" value={String(insuranceChoice.fields.includeInsurance)} />
        <input name="insuranceVersion" type="hidden" value={insuranceChoice.fields.insuranceVersion ?? ""} />
        <FeeFieldsInput fields={insuranceChoice.fee.fields} />
        <input name="offerId" type="hidden" value={offer?.id ?? ""} />
        <p>Fin de l’abonnement : <strong>{shownEndDate ? formatSiteDate(shownEndDate) : "À choisir"}</strong></p>
        <QuoteLines paid={decision.paid} quote={quote} />
        <p>Montant : <strong>{displayTotal ? formatPrice(amountToPay) : "À choisir"}{free ? " (Formule gratuite)" : ""}</strong></p>
      </div>}
    {changed && state.membershipChanged ? <MembershipChangedNotice change={changed} total={displayTotal} movedTo={currentSiteId === siteId ? undefined : siteName} offerOnly={onlyOffersChanged(changed, offeredPlan)} /> : null}
    {editing ? null : <InsuranceChoice choice={insuranceChoice} canCollect={canCollect} disabled={locked} />}
    {editing ? null : <PaymentChoiceField canCollect={canCollect} disabled={!chosenPlan || !startDate} free={free} onChange={setPayment} value={effectivePayment} />}
    {priceOffered ? <PriceChangeField draft={priceDraft} onChange={setPriceDraft} problem={decision.problem} /> : null}
    </fieldset>
    {pinShown ? <div>
      <label className="block text-sm font-medium text-foreground" htmlFor="membership-pin">Code de caisse (4 chiffres)</label>
      <p className="mt-1 text-sm text-muted-foreground">Votre code de caisse personnel confirme cet encaissement.</p>
      {workspace && !workspace.hasCashPin ? <CodeButton /> : null}
      <input autoComplete="off" className={INPUT} id="membership-pin" inputMode="numeric" maxLength={4} minLength={4} name="pin" pattern="[0-9]{4}" required type="password" />
    </div> : null}
    {editing ? <div><label className="block text-sm font-medium text-foreground" htmlFor="membership-recorded-status">Statut enregistré</label><NativeSelect aria-describedby="membership-status-help" className={INPUT} id="membership-recorded-status" name="status" onChange={(event: ChangeEvent<HTMLSelectElement>) => { const next = STATUSES.find((known) => known === event.target.value); if (next) setStatus(next); }} value={status}>{STATUSES.map((status) => <option key={status} value={status}>{membershipStatusLabel(status)}</option>)}</NativeSelect><p className="mt-2 text-sm text-muted-foreground" id="membership-status-help">Un abonnement actif s’affiche comme À venir, Actif ou Expiré selon ses dates et le fuseau horaire du site. Un abonnement suspendu, annulé ou marqué expiré garde ce statut.</p></div> : null}
    <Submit disabled={!ready && !locked} label={submitLabel} />
    </fieldset>
    {state.outcomeUnknown ? <Link className="inline-block text-sm font-semibold text-primary underline" href={`/dashboard/memberships?organization=${encodeURIComponent(organizationId)}`} prefetch={false}>Vérifier les abonnements</Link> : null}
  </form>;
}
