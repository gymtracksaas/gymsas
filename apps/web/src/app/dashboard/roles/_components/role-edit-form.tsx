"use client";

import { Button } from "@/components/ui/button";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import Link from "next/link";
import { useState, useTransition } from "react";
import {
  isSelectablePermission,
  permissionAvailability,
  permissionAvailabilityLabel,
  permissionGroupsOf,
  permissionRequirementLabel,
  UNKNOWN_PERMISSION_LABEL,
  type StaffRolePermissionCatalog,
  type StaffRoleEditPreview,
} from "../contracts";
import { confirmRoleEditAction, previewRoleEditAction } from "../actions";
import { formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import { useInvalidatingAction } from "@/lib/view-data/view-data-context";
import { staffDetailHref } from "../../staff/contracts";
import { applyRoleEditConfirmation, cancelRoleEdit, canConfirmRoleEdit } from "../edit-state";

const shouldInvalidateRoleEdit = (result: { ok: boolean; unknown: boolean }) => result.ok || result.unknown;

export function RoleEditForm({ organizationId, roleId, initialPermissions, catalog, sites }: {
  organizationId: string; roleId: string; initialPermissions: string[]; catalog: StaffRolePermissionCatalog;
  sites: Array<{ id: string; name: string; timezone: string }>;
}) {
  const labels = new Map(catalog.items.map(({ key, label }) => [key, label]));
  const siteNames = new Map(sites.map(({ id, name }) => [id.toLowerCase(), name]));
  const [selected, setSelected] = useState(initialPermissions);
  const [preview, setPreview] = useState<StaffRoleEditPreview | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);
  function describePermission(key: string) {
    const permission = catalog.items.find((item) => item.key === key);
    if (!permission) return <li key={key}>{UNKNOWN_PERMISSION_LABEL}</li>;
    const requirement = permissionRequirementLabel(permission, labels);
    return <li key={key}>
      {permission.label} · {permissionAvailabilityLabel(permissionAvailability(permission))}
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
            {permissionRequirementLabel(permission, labels) ? <span className="mt-1 block text-sm text-muted-foreground">{permissionRequirementLabel(permission, labels)}</span> : null}
            {permission.limitation ? <span className="mt-1 block text-sm text-muted-foreground">{permission.limitation}</span> : null}</span>
        </label>;
      })}
    </fieldset>)}
    <Button variant="unstyled" className="mt-5 rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50" disabled={pending || unknown} onClick={makePreview} type="button">Preview change</Button>
    {message ? <p className="mt-3 text-sm text-warning-foreground" role="status">{message}</p> : null}
    {preview ? <div className="mt-5 rounded-xl border border-success-border bg-background p-4">
      <h3 className="font-semibold">Preview · {preview.affectedCount} affected {preview.affectedCount === 1 ? "employee" : "employees"}</h3>
      <h4 className="mt-3 text-sm font-medium">Added permissions</h4>
      <ul className="mt-1 space-y-1 text-sm">{preview.added.length ? preview.added.map(describePermission) : <li>none</li>}</ul>
      <h4 className="mt-3 text-sm font-medium">Removed permissions</h4>
      <ul className="mt-1 space-y-1 text-sm">{preview.removed.length ? preview.removed.map(describePermission) : <li>none</li>}</ul>
      <p className="mt-1 text-xs text-muted-foreground">Valid until {formatSiteDateTime(preview.expiresAt, sites[0]?.timezone ?? MOROCCO_TIME_ZONE)}. Confirming applies exactly these changes.</p>
      <ul className="mt-3 space-y-2 text-sm">{preview.affectedStaff.map((staff, index) => <li key={staff.membershipId}>
        <Link className={workspaceLinkClass} href={staffDetailHref(staff.membershipId, organizationId)} prefetch={false} rel="noreferrer" target="_blank">Staff member {index + 1}<span className="sr-only"> (opens in a new tab)</span></Link>
        {" · "}{staff.siteIds.map((id) => siteNames.get(id.toLowerCase()) ?? "Unavailable site").join(", ") || "No site access"}
      </li>)}</ul>
      <Button variant="unstyled" className="mt-4 rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground disabled:opacity-50" disabled={pending || unknown} onClick={confirm} type="button">Confirm permission change</Button>
      <Button variant="unstyled" className="ml-3 rounded-lg border border-border px-4 py-2" disabled={pending} onClick={() => { const next = cancelRoleEdit({ selected, preview, unknown, message }); setPreview(next.preview); }} type="button">Cancel</Button>
    </div> : null}
  </section>;
}
