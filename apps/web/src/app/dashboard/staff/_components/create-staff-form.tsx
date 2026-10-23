"use client";

import { useActionState, useEffect, useState } from "react";
import type { CreateStaffAction, CreateStaffState } from "../actions";
import type { StaffRoleDefinition } from "../../roles/contracts";
import { SECONDARY_ACTION_CLASS } from "@/components/actions";

const initial: CreateStaffState = { message: null };

export function CreateStaffForm({
  action, organizationId, sites, roles, idempotencyKey,
}: {
  action: CreateStaffAction;
  organizationId: string;
  sites: { id: string; name: string }[];
  roles: StaffRoleDefinition[];
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState(action, initial);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [roleId, setRoleId] = useState("");
  const [siteIds, setSiteIds] = useState<string[]>([]);
  useEffect(() => {
    if (state.displayName !== undefined) setName(state.displayName);
    if (state.email !== undefined) setEmail(state.email);
    if (state.customRoleId !== undefined) setRoleId(state.customRoleId);
    if (state.siteIds !== undefined) setSiteIds(state.siteIds);
  }, [state]);
  return (
    <form action={formAction} aria-busy={pending} className="grid gap-4 sm:grid-cols-2">
      <input name="organizationId" type="hidden" value={organizationId} />
      <input name="idempotencyKey" type="hidden" value={state.idempotencyKey ?? idempotencyKey} />
      <label className="grid gap-1 text-sm">Name
        <input autoComplete="name" className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" maxLength={120} name="displayName" required value={name} onChange={(event) => setName(event.currentTarget.value)} />
      </label>
      <label className="grid gap-1 text-sm">Email
        <input autoComplete="email" className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" name="email" type="email" required value={email} onChange={(event) => setEmail(event.currentTarget.value)} />
      </label>
      <label className="grid gap-1 text-sm sm:col-span-2">Custom role
        <select className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" name="customRoleId" required value={roleId} onChange={(event) => setRoleId(event.currentTarget.value)}>
          <option value="" disabled>Select one role</option>
          {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
        </select>
      </label>
      <fieldset className="grid gap-2 sm:col-span-2">
        <legend className="text-sm font-semibold">Active site access</legend>
        <p className="text-sm text-slate-400">Choose any sites. Leaving all unchecked gives no site access; organization-wide plan permissions remain organization-wide.</p>
        {sites.map((site) => (
          <label className="flex items-center gap-2 text-sm" key={site.id}>
            <input checked={siteIds.includes(site.id)} name="siteIds" type="checkbox" value={site.id} onChange={(event) => setSiteIds((current) => event.currentTarget.checked ? [...current, site.id] : current.filter((id) => id !== site.id))} />{site.name}
          </label>
        ))}
        {sites.length === 0 ? <p className="text-sm text-slate-400">There are no active sites.</p> : null}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <button className={SECONDARY_ACTION_CLASS} disabled={pending || roles.length === 0} type="submit">
          {pending ? "Creating…" : state.outcomeUnknown ? "Retry reconciliation safely" : "Create staff account"}
        </button>
        <p className="text-xs text-slate-400">A temporary credential is sent through the approved delivery flow and is never shown here.</p>
      </div>
      {state.message ? <p aria-live="polite" className="sm:col-span-2 rounded-lg border border-slate-700 bg-slate-900 p-3 text-sm" role={state.outcomeUnknown ? "alert" : "status"}>{state.message}</p> : null}
    </form>
  );
}
