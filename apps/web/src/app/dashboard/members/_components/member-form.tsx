"use client";

import { useDialogDismiss } from "../../_components/dashboard-form-dialog";
import { useDialogAction, useKeptSite } from "../../_components/form-outcome";

import { operationalFieldClass, FieldLabel } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { startTransition, useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import type { MemberFormAction } from "../actions";
import { memberDetailHref, memberListHref, type Member } from "../contracts";

function SubmitButton({ label, pending, blocked }: { label: string; pending: boolean; blocked: boolean }) {
  return <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={pending || blocked} type="submit">{pending ? "Enregistrement…" : label}</Button>;
}


export function MemberForm({
  action,
  organizationId,
  sites,
  member,
}: {
  action: MemberFormAction;
  organizationId: string;
  sites: Array<{ id: string; name: string }>;
  member?: Member;
}) {
  const submitAction = useDialogAction(action, member ? "Membre mis à jour" : { title: "Membre ajouté", another: "Ajouter un autre membre", view: "Voir le membre" });
  const [state, formAction, pending] = useActionState(submitAction, { message: null });
  const guard = useSurroundingUnsavedChanges();
  const track = guard?.track;
  const dismiss = useDialogDismiss();
  const keptSite = useKeptSite();
  const inFlight = useRef(false);
  useEffect(() => {
    inFlight.current = false;
  }, [state]);

  const errorSummary = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (state.message && !pending) errorSummary.current?.focus();
  }, [state, pending]);

  const unresolved = Boolean(state.outcomeUnknown);
  const [draft, setDraft] = useState({
    siteId: sites.some((site) => site.id === keptSite) ? keptSite : "",
    firstName: member?.firstName ?? "",
    lastName: member?.lastName ?? "",
    phone: member?.phone ?? "",
    email: member?.email ?? "",
    status: member?.status ?? "active",
  });
  const update = (key: keyof typeof draft) => (event: { target: { value: string } }) =>
    setDraft((current) => ({ ...current, [key]: event.target.value }));

  const controlled = (key: keyof typeof draft) => ({ value: draft[key], onChange: update(key) });
  const inputClass = `mt-1.5 ${operationalFieldClass}`;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || unresolved || inFlight.current) return;
    inFlight.current = true;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  };

  const checkMember = (memberId: string) => {
    guard?.saved();
    if (!dismiss) {
      window.location.assign(memberDetailHref(memberId, organizationId));
      return;
    }
    markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
    dismiss();
  };

  const recoveryHref = member
    ? memberDetailHref(member.id, organizationId)
    : memberListHref(organizationId);
  const recoveryLabel = member ? "Voir le membre" : "Vérifier la liste des membres";
  return (
    <form ref={track} action={formAction} onSubmit={submit} aria-busy={pending} className="space-y-5">
      <input name="organizationId" type="hidden" value={organizationId} />
      {member ? <input name="memberId" type="hidden" value={member.id} /> : null}
      {unresolved ? (
        <p aria-live="polite" className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground" role="status">{state.message}</p>
      ) : null}
      <fieldset className="space-y-5 disabled:opacity-70" disabled={pending || unresolved}>
      {member ? (
        <p className="rounded-lg border border-border bg-background px-4 py-3 text-sm text-muted-foreground">
          Site : {sites.find((site) => site.id === member.siteId)?.name ?? "Site attribué"}. Le site et la salle du membre ne peuvent pas être modifiés ici.
        </p>
      ) : (
        <div>
          <FieldLabel htmlFor="siteId">Site</FieldLabel>
          <NativeSelect className={inputClass} id="siteId" name="siteId" required {...controlled("siteId")}>
            <option disabled value="">Choisir un site autorisé</option>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </NativeSelect>
        </div>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
      <div>
        <FieldLabel htmlFor="firstName">Prénom</FieldLabel>
        <input autoComplete="given-name" className={inputClass} id="firstName" maxLength={100} name="firstName" required {...controlled("firstName")} />
      </div>
      <div>
        <FieldLabel htmlFor="lastName">Nom</FieldLabel>
        <input autoComplete="family-name" className={inputClass} id="lastName" maxLength={100} name="lastName" required {...controlled("lastName")} />
      </div>
      </div>
      <div>
        <FieldLabel htmlFor="phone">Téléphone</FieldLabel>
        <p className="mt-1 text-sm text-muted-foreground" id="phone-hint">Facultatif. Par exemple 06 12 34 56 78 ou +212 6 12 34 56 78. Pour un numéro étranger, commencez par + et l’indicatif du pays.</p>
        <input aria-describedby="phone-hint" autoComplete="tel" className={inputClass} id="phone" name="phone" type="tel" {...controlled("phone")} />
      </div>
      <div>
        <FieldLabel htmlFor="email">E-mail</FieldLabel>
        <p className="mt-1 text-sm text-muted-foreground" id="email-hint">Facultatif. Par exemple nom@exemple.com.</p>
        <input aria-describedby="email-hint" maxLength={255} autoComplete="email" className={inputClass} id="email" name="email" type="email" {...controlled("email")} />
      </div>
      <div>
        <FieldLabel htmlFor="status">Statut</FieldLabel>
        <NativeSelect className={inputClass} id="status" name="status" {...controlled("status")}>
          <option value="active">Actif</option>
          <option value="inactive">Inactif</option>
        </NativeSelect>
      </div>
      {state.message && !unresolved ? <p ref={errorSummary} tabIndex={-1} aria-live="polite" className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground" role="alert">{state.message}</p> : null}
      <SubmitButton blocked={unresolved} label={member ? "Enregistrer le membre" : "Ajouter le membre"} pending={pending} />
      </fieldset>
      {unresolved ? (
        <Link className="inline-block text-sm font-semibold text-primary underline" href={recoveryHref} onNavigate={member ? (event) => {
          event.preventDefault();
          checkMember(member.id);
        } : undefined} prefetch={false}>{recoveryLabel}</Link>
      ) : null}
    </form>
  );
}
