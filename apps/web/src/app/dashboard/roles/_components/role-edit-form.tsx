"use client";

import { useState, useTransition } from "react";
import {
  isSelectablePermission,
  permissionAvailability,
  permissionAvailabilityLabel,
  permissionGroupsOf,
  permissionRequirementLabel,
  type StaffRolePermissionCatalog,
  type StaffRoleEditPreview,
} from "../contracts";
import { confirmRoleEditAction, previewRoleEditAction } from "../actions";
import { applyRoleEditConfirmation, cancelRoleEdit, canConfirmRoleEdit } from "../edit-state";

export function RoleEditForm({ organizationId, roleId, initialPermissions, catalog }: {
  organizationId: string; roleId: string; initialPermissions: string[]; catalog: StaffRolePermissionCatalog;
}) {
  const [selected, setSelected] = useState(initialPermissions);
  const [preview, setPreview] = useState<StaffRoleEditPreview | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);
  function describePermission(key: string) {
    const permission = catalog.items.find((item) => item.key === key);
    if (!permission) return <li key={key}>{key} · permission metadata unavailable</li>;
    const requirement = permissionRequirementLabel(permission);
    return <li key={key}>
      {permission.label} ({key}) · {permissionAvailabilityLabel(permissionAvailability(permission))}
      {requirement ? <span className="block text-slate-400">{requirement}</span> : null}
      {permission.limitation ? <span className="block text-slate-400">{permission.limitation}</span> : null}
    </li>;
  }
  const [pending, startTransition] = useTransition();
  function makePreview() {
    setMessage(null);
    startTransition(async () => {
      const result = await previewRoleEditAction({ organizationId, roleId, permissions: selected });
      setPreview(result.preview);
      setUnknown(result.unknown);
      setMessage(result.message);
    });
  }

  function confirm() {
    if (!preview || !canConfirmRoleEdit({ selected, preview, unknown, message })) return;
    setMessage(null);
    startTransition(async () => {
      const result = await confirmRoleEditAction({ organizationId, roleId, intent: preview.intent });
      const next = applyRoleEditConfirmation({ selected, preview, unknown, message }, result);
      setUnknown(next.unknown);
      setMessage(next.message);
      setPreview(next.preview);
      setSelected(next.selected);
    });
  }

  return <section className="mt-8 rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7" aria-busy={pending}>
    <h2 className="text-lg font-semibold">Edit permissions</h2>
    <p className="mt-1 text-sm text-slate-300">Changes affect every active employee assigned to this shared role. Review the exact change before confirming.</p>
    {permissionGroupsOf(catalog).map((group) => <fieldset className="mt-5 space-y-3" key={group.group}>
      <legend className="font-medium">{group.group}</legend>
      {group.permissions.map((permission) => {
        const checked = selected.includes(permission.key);
        const selectable = isSelectablePermission(permission);
        return <label className="flex gap-3 rounded-lg border border-slate-800 p-3" key={permission.key}>
          <input type="checkbox" checked={checked} disabled={pending || (!selectable && !checked)}
            onChange={(event) => { setPreview(null); setSelected((current) => event.target.checked ? [...current, permission.key] : current.filter((key) => key !== permission.key)); }} />
          <span><span className="font-medium">{permission.label}</span><span className="ml-2 text-xs text-slate-400">{permissionAvailabilityLabel(permissionAvailability(permission))}</span>
            {permissionRequirementLabel(permission) ? <span className="mt-1 block text-sm text-slate-400">{permissionRequirementLabel(permission)}</span> : null}
            {permission.limitation ? <span className="mt-1 block text-sm text-slate-400">{permission.limitation}</span> : null}</span>
        </label>;
      })}
    </fieldset>)}
    <button className="mt-5 rounded-lg bg-emerald-600 px-4 py-2 font-medium text-white disabled:opacity-50" disabled={pending || unknown} onClick={makePreview} type="button">Preview change</button>
    {message ? <p className="mt-3 text-sm text-amber-200" role="status">{message}</p> : null}
    {preview ? <div className="mt-5 rounded-xl border border-emerald-900 bg-slate-950 p-4">
      <h3 className="font-semibold">Preview · {preview.affectedCount} affected employees</h3>
      <h4 className="mt-3 text-sm font-medium">Added permissions</h4>
      <ul className="mt-1 space-y-1 text-sm">{preview.added.length ? preview.added.map(describePermission) : <li>none</li>}</ul>
      <h4 className="mt-3 text-sm font-medium">Removed permissions</h4>
      <ul className="mt-1 space-y-1 text-sm">{preview.removed.length ? preview.removed.map(describePermission) : <li>none</li>}</ul>
      <p className="mt-1 text-xs text-slate-400">Expires {preview.expiresAt}. Confirming applies this exact set.</p>
      <ul className="mt-3 space-y-2 text-sm">{preview.affectedStaff.map((staff) => <li key={staff.membershipId}>Staff membership {staff.membershipId} · sites: {staff.siteIds.join(", ") || "no assigned sites"}</li>)}</ul>
      <button className="mt-4 rounded-lg bg-emerald-600 px-4 py-2 font-medium text-white disabled:opacity-50" disabled={pending || unknown} onClick={confirm} type="button">Confirm permission change</button>
      <button className="ml-3 rounded-lg border border-slate-700 px-4 py-2" disabled={pending} onClick={() => { const next = cancelRoleEdit({ selected, preview, unknown, message }); setPreview(next.preview); }} type="button">Cancel</button>
    </div> : null}
  </section>;
}
