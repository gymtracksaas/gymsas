"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { useActionState, useState } from "react";
import type { CreateStaffAction, CreateStaffState } from "../actions";
import type { StaffRoleDefinition, StaffRolePermissionCatalog } from "../../roles/contracts";
import { SECONDARY_ACTION_CLASS } from "@/components/actions";

const initial: CreateStaffState = { message: null };

export function CreateStaffForm({
  action, organizationId, sites, roles, catalog, idempotencyKey,
}: {
  action: CreateStaffAction;
  organizationId: string;
  sites: { id: string; name: string }[];
  roles: StaffRoleDefinition[];
  catalog: StaffRolePermissionCatalog;
  idempotencyKey: string;
}) {
  const [state, formAction, pending] = useActionState(action, initial);
  const name = state.displayName ?? "";
  const email = state.email ?? "";
  const [roleId, setRoleId] = useState("");
  const [selectedSites, setSelectedSites] = useState<string[]>([]);
  const preset = roleId === "cashier" ? catalog.cashierPreset : undefined;
  const permissions = preset?.permissionKeys.map(key => catalog.items.find(item => item.key === key));
  const existing = preset && roles.find(role => role.name.trim().toLowerCase() === preset.name.toLowerCase());
  const conflict = existing && preset && (existing.permissions.length !== preset.permissionKeys.length ||
    preset.permissionKeys.some(key => !existing.permissions.includes(key)));
  const unavailable = permissions?.some(item => !item?.grantable || !item.activated || !item.implemented);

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
        <NativeSelect className="rounded-lg border border-border bg-background px-3 py-2" value={roleId} onChange={event => setRoleId(event.target.value)} name="customRoleId" required>
          <option value="" disabled>Select one role</option>
          {catalog.cashierPreset && <option value="cashier">{catalog.cashierPreset.name} (preset)</option>}
          {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
        </NativeSelect>
      </label>
      {preset && <section className="grid gap-1 sm:col-span-2" aria-label="Caissier permissions">
        <p>Register and renew memberships, collect cash and issue receipts at assigned sites.</p>
        <ul>{preset.permissionKeys.map((key, index) => {
          const item = permissions?.[index];
          return <li key={key}>{item?.label ?? key}{key === "periods.generate" && " — Permet de créer la période à régler lors d’une inscription ou d’un renouvellement."}
            {(!item?.grantable || !item.activated || !item.implemented) && " (unavailable)"}</li>;
        })}</ul>
        {conflict && <p role="alert">An existing Caissier role has different permissions.</p>}
      </section>}
      <fieldset className="grid gap-2 sm:col-span-2">
        <legend className="text-sm font-semibold">Active site access</legend>
        <p className="text-sm text-muted-foreground">{preset ? "Choose at least one active site." : "Choose any sites. Leaving all unchecked gives no site access; organization-wide plan permissions remain organization-wide."}</p>
        {sites.map((site) => (
          <label className="flex items-center gap-2 text-sm" key={site.id}>
            <input checked={selectedSites.includes(site.id)} onChange={event => setSelectedSites(event.target.checked ? [...selectedSites, site.id] : selectedSites.filter(id => id !== site.id))} name="siteIds" type="checkbox" value={site.id} />{site.name}
          </label>
        ))}
        {sites.length === 0 ? <p className="text-sm text-muted-foreground">There are no active sites.</p> : null}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button variant="unstyled" className={SECONDARY_ACTION_CLASS} disabled={pending || !roleId || Boolean(preset && (unavailable || conflict || !selectedSites.length))} type="submit">
          {pending ? "Creating…" : state.outcomeUnknown ? "Retry reconciliation safely" : "Create staff account"}
        </Button>
        <Button type="reset" variant="outline" disabled={pending} onClick={() => { setRoleId(""); setSelectedSites([]); }}>Cancel</Button>
        <p className="text-xs text-muted-foreground">A temporary credential is sent through the approved delivery flow and is never shown here.</p>
      </div>
      {state.message ? <p aria-live="polite" className="sm:col-span-2 rounded-lg border border-border bg-card p-3 text-sm" role={state.outcomeUnknown ? "alert" : "status"}>{state.message}</p> : null}
    </form>
  );
}
