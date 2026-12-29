"use client";

import Link from "next/link";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { updateMemberPhoneAction } from "../../members/actions";
import { memberDetailHref } from "../../members/contracts";
import { useDialogDismiss } from "../dashboard-form-dialog";

const PHONE_UNCERTAIN_MESSAGE = "Nous n’avons pas pu confirmer l’enregistrement du numéro. Ouvrez la fiche du membre avant de réessayer.";

export function usePhoneForm({ isCurrent, memberId, onSaved, organizationId }: {
  isCurrent: () => boolean;
  memberId: string;
  onSaved: (phone: string | null) => void;
  organizationId: string;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [saving, startSaving] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (saving || uncertain) return;
    const entered = new FormData(event.currentTarget).get("phone");
    setError("");
    startSaving(async () => {
      try {
        const result = await updateMemberPhoneAction(organizationId, memberId, typeof entered === "string" ? entered : "");
        if (!isCurrent()) return;
        if (!result.ok) {
          setError(result.message);
          setUncertain(result.outcomeUnknown === true);
          return;
        }
        setOpen(false);
        onSaved(result.phone);
      } catch {
        setError(PHONE_UNCERTAIN_MESSAGE);
        setUncertain(true);
      }
    });
  }

  function cancel() {
    setOpen(false);
    setError("");
  }

  return { cancel, error, open, saving, show: () => setOpen(true), submit, uncertain };
}

export function PhoneForm({ form, label, memberId, onLeave, organizationId }: {
  form: ReturnType<typeof usePhoneForm>;
  label?: string;
  memberId: string;
  onLeave: (() => void) | null;
  organizationId: string;
}) {
  const fieldId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const inRouteDialog = useDialogDismiss() !== null;
  const { error, saving, uncertain } = form;
  const profileHref = memberDetailHref(memberId, organizationId);

  if (!form.open) {
    return <Button aria-label={label} onClick={form.show} ref={addButton} size="operational" type="button" variant="outline">Ajouter un numéro</Button>;
  }
  return (
    <form aria-busy={saving} className="space-y-2" onSubmit={form.submit}>
      <FieldLabel htmlFor={`${fieldId}-phone`}>Téléphone</FieldLabel>
      <Input
        aria-describedby={error ? `${fieldId}-phone-error` : undefined}
        aria-invalid={error ? true : undefined}
        autoComplete="off"
        autoFocus
        className={operationalFieldClass}
        id={`${fieldId}-phone`}
        inputMode="tel"
        name="phone"
        placeholder="06 12 34 56 78"
        readOnly={saving || uncertain}
        required
        type="tel"
      />
      {error ? <p className="text-sm text-danger-foreground" id={`${fieldId}-phone-error`} role="alert">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        {uncertain ? (
          <Button asChild size="operational" variant="outline">
            {onLeave ? (
              <Link
                href={profileHref}
                onNavigate={(event) => {
                  onLeave();
                  if (inRouteDialog || !window.location.pathname.endsWith(`/dashboard/members/${memberId}`)) return;
                  event.preventDefault();
                  window.location.reload();
                }}
                prefetch={false}
                replace={inRouteDialog}
                scroll={false}
              >
                Voir le membre
              </Link>
            ) : <a href={profileHref} rel="noopener" target="_blank">Voir le membre dans un nouvel onglet</a>}
          </Button>
        ) : (
          <>
            <Button disabled={saving} size="operational" type="submit">{saving ? "Enregistrement…" : "Enregistrer le numéro"}</Button>
            <Button disabled={saving} onClick={() => {
              form.cancel();
              requestAnimationFrame(() => addButton.current?.focus());
            }} size="operational" type="button" variant="ghost">Annuler</Button>
          </>
        )}
      </div>
    </form>
  );
}
