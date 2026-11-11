"use client";

import { useActionState, useState } from "react";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import type { MemberFormAction } from "../actions";
import type { Member } from "../contracts";

function SubmitButton({ label, pending }: { label: string; pending: boolean }) {
  return <button className={FORM_SUBMIT_CLASS} disabled={pending} type="submit">{pending ? "Saving…" : label}</button>;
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
  const controlled = (key: keyof typeof draft, fallback: string) =>
    workspace
      ? { value: draft[key], onChange: update(key) }
      : { defaultValue: fallback };
  const inputClass = workspace ? WORKSPACE_INPUT_CLASS : LEGACY_INPUT_CLASS;
  const labelClass = workspace
    ? "block text-sm font-medium text-foreground"
    : "block text-sm font-medium text-slate-200";
  return (
    <form action={formAction} aria-busy={pending} className="space-y-5">
      <input name="organizationId" type="hidden" value={organizationId} />
      {member ? <input name="memberId" type="hidden" value={member.id} /> : null}
      <fieldset className="space-y-5 disabled:opacity-70" disabled={pending}>
      {member ? (
        <p className={workspace ? "rounded-lg border border-border bg-background px-4 py-3 text-sm text-muted-foreground" : "rounded-lg border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-slate-300"}>
          Site: {sites.find((site) => site.id === member.siteId)?.name ?? "Assigned site"}. Member site and organization cannot be changed here.
        </p>
      ) : (
        <div>
          <label className={labelClass} htmlFor="siteId">Site</label>
          <select className={inputClass} id="siteId" name="siteId" required {...controlled("siteId", "")}>
            <option disabled value="">Choose an authorized site</option>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </div>
      )}
      <div>
        <label className={labelClass} htmlFor="firstName">First name</label>
        <input autoComplete="given-name" className={inputClass} id="firstName" maxLength={100} name="firstName" required {...controlled("firstName", member?.firstName ?? "")} />
      </div>
      <div>
        <label className={labelClass} htmlFor="lastName">Last name</label>
        <input autoComplete="family-name" className={inputClass} id="lastName" maxLength={100} name="lastName" required {...controlled("lastName", member?.lastName ?? "")} />
      </div>
      <div>
        <label className={labelClass} htmlFor="phone">Phone</label>
        <input autoComplete="tel" className={inputClass} id="phone" name="phone" type="tel" {...controlled("phone", member?.phone ?? "")} />
      </div>
      <div>
        <label className={labelClass} htmlFor="email">Email</label>
        <input autoComplete="email" className={inputClass} id="email" name="email" type="email" {...controlled("email", member?.email ?? "")} />
      </div>
      <div>
        <label className={labelClass} htmlFor="status">Status</label>
        <select className={inputClass} id="status" name="status" {...controlled("status", member?.status ?? "active")}>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
      </div>
      {state.message ? <p aria-live="polite" className="rounded-lg border border-rose-800 bg-rose-950/50 px-4 py-3 text-sm text-rose-100" role="alert">{state.message}</p> : null}
      <SubmitButton label={member ? "Save member" : "Create member"} pending={pending} />
      </fieldset>
    </form>
  );
}
