"use client";

import { useActionState, useState } from "react";
import Link from "next/link";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import type { MemberFormAction } from "../actions";
import { memberDetailHref, memberListHref, type Member } from "../contracts";

function SubmitButton({ label, pending, blocked }: { label: string; pending: boolean; blocked: boolean }) {
  return <button className={FORM_SUBMIT_CLASS} disabled={pending || blocked} type="submit">{pending ? "Saving…" : label}</button>;
}

const LEGACY_INPUT_CLASS =
  "mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-base text-white focus:border-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:opacity-60 sm:text-sm";

const WORKSPACE_INPUT_CLASS =
  "mt-1.5 h-11 w-full rounded-lg border border-border bg-background px-3 text-base text-foreground focus:border-emerald-300 focus:outline-none focus-visible:ring-3 focus-visible:ring-emerald-300/50 disabled:opacity-60 sm:text-sm";

export function MemberForm({
  action,
  organizationId,
  sites,
  member,
  appearance = "legacy",
}: {
  action: MemberFormAction;
  organizationId: string;
  sites: Array<{ id: string; name: string }>;
  member?: Member;
  /** Route-local presentation variant; the fields and action are identical. */
  appearance?: "legacy" | "workspace";
}) {
  const [state, formAction, pending] = useActionState(action, { message: null });
  const workspace = appearance === "workspace";
  // A write the API could not confirm is not a success and not a rejection:
  // the record may already hold the new values. The form stops here and sends
  // the operator to the record instead of dispatching the same write again.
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
  // The fields are rendered from the draft in every appearance: React resets
  // an uncontrolled input when a Server Action completes, and the values an
  // operator entered must survive that reset - above all when the write is
  // unresolved and the operator has to compare them with the record.
  const controlled = (key: keyof typeof draft) => ({ value: draft[key], onChange: update(key) });
  const inputClass = workspace ? WORKSPACE_INPUT_CLASS : LEGACY_INPUT_CLASS;
  const labelClass = workspace
    ? "block text-sm font-medium text-foreground"
    : "block text-sm font-medium text-slate-200";
  // The recovery destination is organization-scoped and never names a member
  // that is not known: a creation has no id yet, so it points at the list the
  // operator is authorized to read.
  const recoveryHref = member
    ? memberDetailHref(member.id, organizationId)
    : memberListHref(organizationId);
  const recoveryLabel = member ? "Open the member record" : "Open the member list";
  return (
    <form action={formAction} aria-busy={pending} className="space-y-5">
      <input name="organizationId" type="hidden" value={organizationId} />
      {member ? <input name="memberId" type="hidden" value={member.id} /> : null}
      {unresolved ? (
        <p aria-live="polite" className="rounded-lg border border-amber-800 bg-amber-950/50 px-4 py-3 text-sm text-amber-100" role="status">{state.message}</p>
      ) : null}
      <fieldset className="space-y-5 disabled:opacity-70" disabled={pending || unresolved}>
      {member ? (
        <p className={workspace ? "rounded-lg border border-border bg-background px-4 py-3 text-sm text-muted-foreground" : "rounded-lg border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-slate-300"}>
          Site: {sites.find((site) => site.id === member.siteId)?.name ?? "Assigned site"}. Member site and organization cannot be changed here.
        </p>
      ) : (
        <div>
          <label className={labelClass} htmlFor="siteId">Site</label>
          <select className={inputClass} id="siteId" name="siteId" required {...controlled("siteId")}>
            <option disabled value="">Choose an authorized site</option>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </div>
      )}
      <div>
        <label className={labelClass} htmlFor="firstName">First name</label>
        <input autoComplete="given-name" className={inputClass} id="firstName" maxLength={100} name="firstName" required {...controlled("firstName")} />
      </div>
      <div>
        <label className={labelClass} htmlFor="lastName">Last name</label>
        <input autoComplete="family-name" className={inputClass} id="lastName" maxLength={100} name="lastName" required {...controlled("lastName")} />
      </div>
      <div>
        <label className={labelClass} htmlFor="phone">Phone</label>
        <input autoComplete="tel" className={inputClass} id="phone" name="phone" type="tel" {...controlled("phone")} />
      </div>
      <div>
        <label className={labelClass} htmlFor="email">Email</label>
        <input autoComplete="email" className={inputClass} id="email" name="email" type="email" {...controlled("email")} />
      </div>
      <div>
        <label className={labelClass} htmlFor="status">Status</label>
        <select className={inputClass} id="status" name="status" {...controlled("status")}>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
      </div>
      {state.message && !unresolved ? <p aria-live="polite" className="rounded-lg border border-rose-800 bg-rose-950/50 px-4 py-3 text-sm text-rose-100" role="alert">{state.message}</p> : null}
      <SubmitButton blocked={unresolved} label={member ? "Save member" : "Create member"} pending={pending} />
      </fieldset>
      {unresolved ? (
        <Link className="inline-block text-sm font-semibold text-emerald-300 underline" href={recoveryHref}>{recoveryLabel}</Link>
      ) : null}
    </form>
  );
}
