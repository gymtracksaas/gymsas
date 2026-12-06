"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { useActionState } from "react";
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
  const name = state.displayName ?? "";
  const email = state.email ?? "";
  const roleId = state.customRoleId ?? "";
  const siteIds = state.siteIds ?? [];
  return (
    <form action={formAction} aria-busy={pending} className="grid gap-4 sm:grid-cols-2">
      <input name="organizationId" type="hidden" value={organizationId} />
      <input name="idempotencyKey" type="hidden" value={state.idempotencyKey ?? idempotencyKey} />
      <label className="grid gap-1 text-sm">Name
        <input autoComplete="name" className="rounded-lg border border-border bg-background px-3 py-2" defaultValue={name} maxLength={120} name="displayName" required />
      </label>
      <label className="grid gap-1 text-sm">Email
        <input autoComplete="email" className="rounded-lg border border-border bg-background px-3 py-2" defaultValue={email} name="email" type="email" required />
      </label>
      <label className="grid gap-1 text-sm sm:col-span-2">Custom role
        <NativeSelect className="rounded-lg border border-border bg-background px-3 py-2" defaultValue={roleId} name="customRoleId" required>
          <option value="" disabled>Select one role</option>
          {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
        </NativeSelect>
      </label>
      <fieldset className="grid gap-2 sm:col-span-2">
        <legend className="text-sm font-semibold">Active site access</legend>
        <p className="text-sm text-muted-foreground">Choose any sites. Leaving all unchecked gives no site access; organization-wide plan permissions remain organization-wide.</p>
        {sites.map((site) => (
          <label className="flex items-center gap-2 text-sm" key={site.id}>
            <input defaultChecked={siteIds.includes(site.id)} name="siteIds" type="checkbox" value={site.id} />{site.name}
          </label>
        ))}
        {sites.length === 0 ? <p className="text-sm text-muted-foreground">There are no active sites.</p> : null}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button variant="unstyled" className={SECONDARY_ACTION_CLASS} disabled={pending || roles.length === 0} type="submit">
          {pending ? "Creating…" : state.outcomeUnknown ? "Retry reconciliation safely" : "Create staff account"}
        </Button>
        <p className="text-xs text-muted-foreground">A temporary credential is sent through the approved delivery flow and is never shown here.</p>
      </div>
      {state.message ? <p aria-live="polite" className="sm:col-span-2 rounded-lg border border-border bg-card p-3 text-sm" role={state.outcomeUnknown ? "alert" : "status"}>{state.message}</p> : null}
    </form>
  );
}
