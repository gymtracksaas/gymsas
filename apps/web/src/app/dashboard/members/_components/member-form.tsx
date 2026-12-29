"use client";

import { useDialogDismiss } from "../../_components/dashboard-form-dialog";
import { useCloseForRecord, useDialogAction, useKeptSite } from "../../_components/form-outcome";

import { operationalFieldClass, FieldLabel } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { startTransition, useActionState, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { unstable_isUnrecognizedActionError, unstable_rethrow, useRouter } from "next/navigation";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import type { MemberFormAction, MemberFormState } from "../actions";
import { EMPTY_MEMBER_PREFILL, type MemberPrefill } from "../../_lib/member-prefill";
import { MEMBER_CREATE_UNCERTAIN_MESSAGE, MEMBER_FULL_NAME_MAX_LENGTH, memberDetailHref, memberFullName, memberListHref, type Member } from "../contracts";
import { setConfirmedDuplicates } from "../possible-duplicates";
import { DuplicateWarningPanel, useDuplicateWarning } from "./duplicate-warning";
import { MemberLimitDialog } from "./member-limit-dialog";

const subscribeHydration = () => () => {};

function keepingLostAnswers(action: MemberFormAction): MemberFormAction {
  return async (state, data) => {
    try {
      return await action(state, data);
    } catch (error) {
      unstable_rethrow(error);
      if (unstable_isUnrecognizedActionError(error)) throw error;
      return { message: MEMBER_CREATE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
  };
}

function markingSavedMember(action: MemberFormAction, organizationId: string): MemberFormAction {
  return async (state, data) => {
    const result = await action(state, data);
    if (result.savedHref) markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
    return result;
  };
}

function SubmitButton({ label, pending, blocked }: { label: string; pending: boolean; blocked: boolean }) {
  return <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={pending || blocked} type="submit">{pending ? "Enregistrement…" : label}</Button>;
}


export function MemberForm({
  action,
  organizationId,
  sites,
  member,
  prefill = EMPTY_MEMBER_PREFILL,
  isOwner = false,
}: {
  action: MemberFormAction;
  organizationId: string;
  sites: Array<{ id: string; name: string }>;
  member?: Member;
  prefill?: MemberPrefill;
  isOwner?: boolean;
}) {
  const baseAction = member ? action : keepingLostAnswers(action);
  const submitAction = useDialogAction(markingSavedMember(baseAction, organizationId), member ? "Membre mis à jour" : { title: "Membre ajouté", another: "Ajouter un autre membre", view: "Voir le membre" });
  const attemptKey = useRef<string | null>(null);
  const [limitDialogOpen, setLimitDialogOpen] = useState(false);
  const [state, formAction, pending] = useActionState<MemberFormState, FormData>(async (previous, data) => {
    const next = await submitAction(previous, data);
    if (next.limitReached) {
      attemptKey.current = null;
      setLimitDialogOpen(true);
    }
    return next;
  }, { message: null });
  const guard = useSurroundingUnsavedChanges();
  const track = guard?.track;
  const dismiss = useDialogDismiss();
  const keptSite = useKeptSite();
  const closeForRecord = useCloseForRecord();
  const router = useRouter();
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  const warning = useDuplicateWarning(state);
  const attempt = useRef<FormData | null>(null);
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
    fullName: member ? memberFullName(member) : prefill.fullName,
    phone: member?.phone ?? prefill.phone,
    email: member?.email ?? "",
    status: member?.status ?? "active",
  });
  const update = (key: keyof typeof draft) => (event: { target: { value: string } }) => {
    if (key !== "email" && key !== "status") warning.forget();
    setDraft((current) => ({ ...current, [key]: event.target.value }));
  };

  const controlled = (key: keyof typeof draft) => ({ value: draft[key], onChange: update(key) });
  const inputClass = `mt-1.5 ${operationalFieldClass}`;

  const send = (form: HTMLFormElement, confirmedIds: readonly string[]) => {
    if (pending || unresolved || inFlight.current) return;
    inFlight.current = true;
    const data = new FormData(form);
    if (!member) {
      attemptKey.current ??= crypto.randomUUID();
      data.set("idempotencyKey", attemptKey.current);
      setConfirmedDuplicates(data, confirmedIds);
      attempt.current = data;
    }
    startTransition(() => formAction(data));
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (warning.duplicates) return;
    send(event.currentTarget, warning.confirmedIds);
  };

  const retry = () => {
    const data = attempt.current;
    if (!data || pending || inFlight.current) return;
    inFlight.current = true;
    startTransition(() => formAction(data));
  };

  const openProfile = (href: string) => {
    const leave = () => {
      if (!closeForRecord) {
        window.location.assign(href);
        return;
      }
      closeForRecord();
      router.push(href, { scroll: false });
    };
    if (guard) guard.run(leave);
    else leave();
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
        <p ref={errorSummary} tabIndex={-1} aria-live="polite" className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground" role="status">{state.message}</p>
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
      <div>
        <FieldLabel htmlFor="fullName">Nom complet</FieldLabel>
        <input autoComplete="name" className={inputClass} id="fullName" maxLength={MEMBER_FULL_NAME_MAX_LENGTH} name="fullName" required {...controlled("fullName")} />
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
      {warning.duplicates ? (
        <DuplicateWarningPanel
          duplicates={warning.duplicates}
          onCreate={(form) => send(form, warning.confirm())}
          onEdit={warning.forget}
          onOpenProfile={openProfile}
          organizationId={organizationId}
          pending={pending}
        />
      ) : (
        <SubmitButton blocked={unresolved || (!member && !hydrated)} label={member ? "Enregistrer le membre" : "Ajouter le membre"} pending={pending} />
      )}
      </fieldset>
      {unresolved && !member ? (
        <Button className="w-full sm:w-auto" disabled={pending} onClick={retry} size="operational" type="button">
          {pending ? "Vérification…" : "Réessayer"}
        </Button>
      ) : null}
      {unresolved ? (
        <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline" href={recoveryHref} onNavigate={member ? (event) => {
          event.preventDefault();
          checkMember(member.id);
        } : undefined} prefetch={false}>{recoveryLabel}</Link>
      ) : null}
      <MemberLimitDialog
        open={limitDialogOpen}
        organizationId={organizationId}
        siteId={draft.siteId || member?.siteId || undefined}
        isOwner={isOwner}
        onClose={() => setLimitDialogOpen(false)}
      />
    </form>
  );
}
