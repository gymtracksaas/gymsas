"use client";

import { useDialogAction } from "../../_components/form-outcome";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { useActionState, useState, type ChangeEvent } from "react";
import { useFormStatus } from "react-dom";
import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import { formatPrice } from "@/lib/format";
import Link from "next/link";
import type { MembershipFormAction } from "../actions";
import type { Membership } from "../contracts";
import { membershipStatusLabel } from "../status-label";
import { MemberCombobox } from "./member-combobox";

const INPUT = "mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm";
const STATUSES = ["active", "expired", "cancelled", "suspended"] as const;

function useAvailableChoice(options: ReadonlyArray<{ id: string }> | undefined, initial = "") {
  const [value, setValue] = useState(initial);
  if (value && !options?.some((option) => option.id === value)) setValue("");
  return { value, onChange: (event: ChangeEvent<HTMLSelectElement>) => setValue(event.target.value) };
}

function Submit({ editing }: { editing: boolean }) {
  const { pending } = useFormStatus();
  const idleLabel = editing ? "Enregistrer l’abonnement" : "Créer un abonnement";
  return <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={pending} type="submit">{pending ? "Enregistrement…" : idleLabel}</Button>;
}

export function MembershipForm({ action, organizationId, siteId, sites, memberPicker, plans, membership, selectedMember, agreementLocked }: {
  action: MembershipFormAction;
  organizationId: string;
  siteId?: string;
  sites?: Array<{ id: string; name: string }>;
  memberPicker?: boolean;
  plans: Array<{ id: string; name: string; price: string; currency: string; isActive: boolean }>;
  membership?: Membership;
  selectedMember?: { id: string; name: string };
  agreementLocked?: boolean;
}) {
  const submitAction = useDialogAction(action, membership ? "Abonnement mis à jour" : { title: "Abonnement créé", another: "Créer un autre abonnement", view: "Voir l’abonnement" });
  const [state, formAction] = useActionState(submitAction, { message: null });
  const planChoice = useAvailableChoice(plans, membership?.planId);
  const track = useSurroundingUnsavedChanges()?.track;
  return <form ref={track} action={formAction} className="space-y-5">
    {state.outcomeUnknown ? <p aria-live="polite" className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground" role="status">{state.message} Vérifiez l’abonnement avant de réessayer.</p> : null}
    <fieldset className="space-y-5" disabled={Boolean(state.outcomeUnknown)}>
    <input name="organizationId" type="hidden" value={organizationId} />
    {selectedMember ? <div><input name="memberId" type="hidden" value={selectedMember.id} /><p className="text-sm text-foreground">Membre : {selectedMember.name}</p></div> : null}
    {membership ? <input name="membershipId" type="hidden" value={membership.id} /> : <input name="siteId" type="hidden" value={siteId ?? ""} />}
    {!membership && siteId && sites ? <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-foreground/80">Site : {sites.find((site) => site.id === siteId)?.name ?? "Site autorisé"}.</p> : null}
    {!membership && memberPicker && siteId ? <MemberCombobox key={`${organizationId}:${siteId}`} organizationId={organizationId} siteId={siteId} /> : null}
    {agreementLocked && membership ? <div><input name="planId" type="hidden" value={membership.planId} /><p className="text-sm text-foreground">Formule : {plans.find((plan) => plan.id.toLowerCase() === membership.planId.toLowerCase())?.name ?? "Formule actuelle"}</p></div> :
      <div><label className="block text-sm font-medium text-foreground" htmlFor="planId">Formule</label><NativeSelect className={INPUT} {...planChoice} id="planId" name="planId" required><option disabled value="">Choisir une formule</option>{plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {formatPrice(plan.price, plan.currency)}{plan.isActive ? "" : " · inactive"}</option>)}</NativeSelect></div>}
    <div><label className="block text-sm font-medium text-foreground" htmlFor="startDate">Date de début</label><input className={INPUT} defaultValue={membership?.startDate ?? ""} id="startDate" name="startDate" readOnly={Boolean(agreementLocked)} required type="date" /></div>
    <div><label className="block text-sm font-medium text-foreground" htmlFor="endDate">Date de fin</label><input className={INPUT} defaultValue={membership?.endDate ?? ""} id="endDate" name="endDate" readOnly={Boolean(agreementLocked)} required type="date" /></div>
    <div><label className="block text-sm font-medium text-foreground" htmlFor="membership-recorded-status">Statut enregistré</label><NativeSelect aria-describedby="membership-status-help" className={INPUT} defaultValue={membership?.status ?? "active"} id="membership-recorded-status" name="status">{STATUSES.map((status) => <option key={status} value={status}>{membershipStatusLabel(status)}</option>)}</NativeSelect><p className="mt-2 text-sm text-muted-foreground" id="membership-status-help">Un abonnement actif s’affiche comme À venir, Actif ou Expiré selon ses dates et le fuseau horaire du site. Un abonnement suspendu, annulé ou marqué expiré garde ce statut.</p></div>
    {state.message && !state.outcomeUnknown ? <p aria-live="polite" className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground" role="alert">{state.message}</p> : null}
    <Submit editing={Boolean(membership)} />
    </fieldset>
    {state.outcomeUnknown ? <Link className="inline-block text-sm font-semibold text-primary underline" href={`/dashboard/memberships?organization=${encodeURIComponent(organizationId)}`} prefetch={false}>Vérifier les abonnements</Link> : null}
  </form>;
}
