"use client";

import { Button } from "@/components/ui/button";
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
import { useInvalidatingAction } from "@/lib/view-data/view-data-context";
import { applyRoleEditConfirmation, cancelRoleEdit, canConfirmRoleEdit } from "../edit-state";

const shouldInvalidateRoleEdit = (result: { ok: boolean; unknown: boolean }) => result.ok || result.unknown;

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
      {requirement ? <span className="block text-muted-foreground">{requirement}</span> : null}
      {permission.limitation ? <span className="block text-muted-foreground">{permission.limitation}</span> : null}
    </li>;
  }
  const invalidatingConfirm = useInvalidatingAction(confirmRoleEditAction, "role-changed", shouldInvalidateRoleEdit);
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
      const result = await invalidatingConfirm({ organizationId, roleId, intent: preview.intent });
      const next = applyRoleEditConfirmation({ selected, preview, unknown, message }, result);
      setUnknown(next.unknown);
      setMessage(next.message);
      setPreview(next.preview);
      setSelected(next.selected);
    });
  }

  return <section className="mt-8 rounded-2xl border border-border bg-card p-5 sm:p-7" aria-busy={pending}>
    <h2 className="text-lg font-semibold">Edit permissions</h2>
    <p className="mt-1 text-sm text-foreground/80">Changes affect every active employee assigned to this shared role. Review the exact change before confirming.</p>
    {permissionGroupsOf(catalog).map((group) => <fieldset className="mt-5 space-y-3" key={group.group}>
      <legend className="font-medium">{group.group}</legend>
      {group.permissions.map((permission) => {
        const checked = selected.includes(permission.key);
        const selectable = isSelectablePermission(permission);
        return <label className="flex gap-3 rounded-lg border border-border p-3" key={permission.key}>
          <input type="checkbox" checked={checked} disabled={pending || (!selectable && !checked)}
            onChange={(event) => { setPreview(null); setSelected((current) => event.target.checked ? [...current, permission.key] : current.filter((key) => key !== permission.key)); }} />
          <span><span className="font-medium">{permission.label}</span><span className="ml-2 text-xs text-muted-foreground">{permissionAvailabilityLabel(permissionAvailability(permission))}</span>
            {permissionRequirementLabel(permission) ? <span className="mt-1 block text-sm text-muted-foreground">{permissionRequirementLabel(permission)}</span> : null}
            {permission.limitation ? <span className="mt-1 block text-sm text-muted-foreground">{permission.limitation}</span> : null}</span>
        </label>;
      })}
    </fieldset>)}
    <Button variant="unstyled" className="mt-5 rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50" disabled={pending || unknown} onClick={makePreview} type="button">Preview change</Button>
    {message ? <p className="mt-3 text-sm text-warning-foreground" role="status">{message}</p> : null}
    {preview ? <div className="mt-5 rounded-xl border border-success-border bg-background p-4">
      <h3 className="font-semibold">Preview · {preview.affectedCount} affected employees</h3>
      <h4 className="mt-3 text-sm font-medium">Added permissions</h4>
      <ul className="mt-1 space-y-1 text-sm">{preview.added.length ? preview.added.map(describePermission) : <li>none</li>}</ul>
      <h4 className="mt-3 text-sm font-medium">Removed permissions</h4>
      <ul className="mt-1 space-y-1 text-sm">{preview.removed.length ? preview.removed.map(describePermission) : <li>none</li>}</ul>
      <p className="mt-1 text-xs text-muted-foreground">Expires {preview.expiresAt}. Confirming applies this exact set.</p>
      <ul className="mt-3 space-y-2 text-sm">{preview.affectedStaff.map((staff) => <li key={staff.membershipId}>Staff membership {staff.membershipId} · sites: {staff.siteIds.join(", ") || "no assigned sites"}</li>)}</ul>
      <Button variant="unstyled" className="mt-4 rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50" disabled={pending || unknown} onClick={confirm} type="button">Confirm permission change</Button>
      <Button variant="unstyled" className="ml-3 rounded-lg border border-border px-4 py-2" disabled={pending} onClick={() => { const next = cancelRoleEdit({ selected, preview, unknown, message }); setPreview(next.preview); }} type="button">Cancel</Button>
    </div> : null}
  </section>;
}
