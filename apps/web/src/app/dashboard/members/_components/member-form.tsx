"use client";

import { operationalFieldClass, FieldLabel } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import type { MemberFormAction } from "../actions";
import { memberDetailHref, memberListHref, type Member } from "../contracts";

function SubmitButton({ label, pending, blocked }: { label: string; pending: boolean; blocked: boolean }) {
  return <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={pending || blocked} type="submit">{pending ? "Saving…" : label}</Button>;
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
  const [state, formAction, pending] = useActionState(action, { message: null });
  const track = useSurroundingUnsavedChanges()?.track;

  const errorSummary = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (state.message && !pending) errorSummary.current?.focus();
  }, [state, pending]);

  const unresolved = Boolean(state.outcomeUnknown);
  const [draft, setDraft] = useState({
    siteId: "",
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

  const recoveryHref = member
    ? memberDetailHref(member.id, organizationId)
    : memberListHref(organizationId);
  const recoveryLabel = member ? "Open the member record" : "Open the member list";
  return (
    <form ref={track} action={formAction} aria-busy={pending} className="space-y-5">
      <input name="organizationId" type="hidden" value={organizationId} />
      {member ? <input name="memberId" type="hidden" value={member.id} /> : null}
      {unresolved ? (
        <p aria-live="polite" className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground" role="status">{state.message}</p>
      ) : null}
      <fieldset className="space-y-5 disabled:opacity-70" disabled={pending || unresolved}>
      {member ? (
        <p className="rounded-lg border border-border bg-background px-4 py-3 text-sm text-muted-foreground">
          Site: {sites.find((site) => site.id === member.siteId)?.name ?? "Assigned site"}. Member site and organization cannot be changed here.
        </p>
      ) : (
        <div>
          <FieldLabel htmlFor="siteId">Site</FieldLabel>
          <NativeSelect className={inputClass} id="siteId" name="siteId" required {...controlled("siteId")}>
            <option disabled value="">Choose an authorized site</option>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </NativeSelect>
        </div>
      )}
      <div>
        <FieldLabel htmlFor="firstName">First name</FieldLabel>
        <input autoComplete="given-name" className={inputClass} id="firstName" maxLength={100} name="firstName" required {...controlled("firstName")} />
      </div>
      <div>
        <FieldLabel htmlFor="lastName">Last name</FieldLabel>
        <input autoComplete="family-name" className={inputClass} id="lastName" maxLength={100} name="lastName" required {...controlled("lastName")} />
      </div>
      <div>
        <FieldLabel htmlFor="phone">Phone</FieldLabel>
        <p className="mt-1 text-sm text-muted-foreground" id="phone-hint">Optional. Use 10 digits starting with 05, 06 or 07, or an international number starting with +.</p>
        <input aria-describedby="phone-hint" autoComplete="tel" className={inputClass} id="phone" name="phone" type="tel" {...controlled("phone")} />
      </div>
      <div>
        <FieldLabel htmlFor="email">Email</FieldLabel>
        <p className="mt-1 text-sm text-muted-foreground" id="email-hint">Optional. For example, name@example.com.</p>
        <input aria-describedby="email-hint" maxLength={255} autoComplete="email" className={inputClass} id="email" name="email" type="email" {...controlled("email")} />
      </div>
      <div>
        <FieldLabel htmlFor="status">Status</FieldLabel>
        <NativeSelect className={inputClass} id="status" name="status" {...controlled("status")}>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </NativeSelect>
      </div>
      {state.message && !unresolved ? <p ref={errorSummary} tabIndex={-1} aria-live="polite" className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground" role="alert">{state.message}</p> : null}
      <SubmitButton blocked={unresolved} label={member ? "Save member" : "Create member"} pending={pending} />
      </fieldset>
      {unresolved ? (
        <Link className="inline-block text-sm font-semibold text-primary underline" href={recoveryHref} prefetch={false}>{recoveryLabel}</Link>
      ) : null}
    </form>
  );
}
