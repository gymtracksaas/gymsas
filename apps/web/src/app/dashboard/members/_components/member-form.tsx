"use client";

import { useActionState } from "react";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import type { MemberFormAction } from "../actions";
import type { Member } from "../contracts";

function SubmitButton({ label, pending }: { label: string; pending: boolean }) {
  return <button className={FORM_SUBMIT_CLASS} disabled={pending} type="submit">{pending ? "Saving…" : label}</button>;
}

const inputClass = "mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-base text-white focus:border-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:opacity-60 sm:text-sm";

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
  return (
    <form action={formAction} aria-busy={pending} className="space-y-5">
      <input name="organizationId" type="hidden" value={organizationId} />
      {member ? <input name="memberId" type="hidden" value={member.id} /> : null}
      <fieldset className="space-y-5 disabled:opacity-70" disabled={pending}>
      {member ? (
        <p className="rounded-lg border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-slate-300">
          Site: {sites.find((site) => site.id === member.siteId)?.name ?? "Assigned site"}. Member site and organization cannot be changed here.
        </p>
      ) : (
        <div>
          <label className="block text-sm font-medium text-slate-200" htmlFor="siteId">Site</label>
          <select className={inputClass} defaultValue="" id="siteId" name="siteId" required>
            <option disabled value="">Choose an authorized site</option>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </div>
      )}
      <div>
        <label className="block text-sm font-medium text-slate-200" htmlFor="firstName">First name</label>
        <input autoComplete="given-name" className={inputClass} defaultValue={member?.firstName ?? ""} id="firstName" maxLength={100} name="firstName" required />
      </div>
      <div>
        <label className="block text-sm font-medium text-slate-200" htmlFor="lastName">Last name</label>
        <input autoComplete="family-name" className={inputClass} defaultValue={member?.lastName ?? ""} id="lastName" maxLength={100} name="lastName" required />
      </div>
      <div>
        <label className="block text-sm font-medium text-slate-200" htmlFor="phone">Phone</label>
        <input autoComplete="tel" className={inputClass} defaultValue={member?.phone ?? ""} id="phone" name="phone" type="tel" />
      </div>
      <div>
        <label className="block text-sm font-medium text-slate-200" htmlFor="email">Email</label>
        <input autoComplete="email" className={inputClass} defaultValue={member?.email ?? ""} id="email" name="email" type="email" />
      </div>
      <div>
        <label className="block text-sm font-medium text-slate-200" htmlFor="status">Status</label>
        <select className={inputClass} defaultValue={member?.status ?? "active"} id="status" name="status">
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
