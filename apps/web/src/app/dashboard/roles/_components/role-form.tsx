"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import {
  EMPTY_ROLE_FORM_STATE,
  isSelectablePermission,
  permissionAvailability,
  permissionAvailabilityLabel,
  permissionGroupsOf,
  permissionRequirementLabel,
  roleListHref,
  type RoleFormAction,
  type StaffRolePermissionCatalog,
} from "../contracts";

/**
 * The role creation form (GYM-82).
 *
 * Every permission is its own labelled checkbox inside a labelled group, so a
 * keyboard or screen-reader user can reach and toggle each one. Nothing is
 * selected to begin with: a new role starts with no permission at all. The
 * prerequisites an operation has are shown next to its checkbox as
 * information: they never select a grant for the Owner, and they never make a
 * definition invalid.
 *
 * The name and the selection are held in component state, so a recoverable
 * failure (a duplicate name, an inactive organization, a temporarily
 * unavailable service) returns the form with everything the Owner typed still
 * in place.
 *
 * An unresolved outcome - a timeout, a server error, a response that does not
 * match the contract - is different: the write may or may not have been
 * applied, so the form blocks the next submission and offers the role
 * directory instead of claiming the write failed.
 */
export function RoleForm({
  action,
  organizationId,
  catalog,
}: {
  action: RoleFormAction;
  organizationId: string;
  catalog: StaffRolePermissionCatalog;
}) {
  const [state, formAction, pending] = useActionState(
    action,
    EMPTY_ROLE_FORM_STATE,
  );
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const groups = permissionGroupsOf(catalog);

  // The action echoes the values it was given: they are the record of the
  // last attempt, and they are what the form shows while an outcome is
  // unresolved. React may reset a form's own fields around an action, so the
  // values the Owner entered are restored from the state here instead of
  // being trusted to survive.
  const [attempted, setAttempted] = useState(state);
  if (attempted !== state) {
    setAttempted(state);
    if (state.name !== undefined) setName(state.name);
    if (state.permissions !== undefined) setSelected(state.permissions);
  }

  const uncertain = state.outcomeUnknown === true;
  const blocked = pending || uncertain;

  const toggle = (key: string, checked: boolean) => {
    setSelected((current) =>
      checked ? [...current, key] : current.filter((entry) => entry !== key),
    );
  };

  return (
    <form action={formAction} aria-busy={pending} className="space-y-6">
      <input name="organizationId" type="hidden" value={organizationId} />
      <div>
        <label className="block text-sm font-medium text-slate-200" htmlFor="name">
          Role name
        </label>
        <input
          aria-describedby="name-hint"
          autoComplete="off"
          className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-base text-white focus:border-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:opacity-60 sm:text-sm"
          disabled={blocked}
          id="name"
          maxLength={60}
          name="name"
          onChange={(event) => setName(event.target.value)}
          required
          type="text"
          value={name}
        />
        <p className="mt-2 text-xs text-slate-400" id="name-hint">
          Up to 60 characters. The name must be unique in this gym. &ldquo;Owner&rdquo; and
          &ldquo;platform_admin&rdquo; are reserved and cannot be used.
        </p>
      </div>

      <fieldset className="space-y-5 border-0 p-0" disabled={blocked}>
        <legend className="text-sm font-medium text-slate-200">Permissions</legend>
        <p className="text-xs text-slate-400">
          Nothing is selected to begin with. A permission only grants access once its
          operation is implemented and activated for this deployment, so a stored
          permission may still describe nothing that works yet. Where an operation
          needs another permission as well, that is stated below it.
        </p>
        {groups.map((group) => (
          <fieldset className="rounded-xl border border-slate-800 bg-slate-900 p-4" key={group.group}>
            <legend className="px-1 text-sm font-semibold text-slate-100">{group.group}</legend>
            <ul className="space-y-3">
              {group.permissions.map((permission) => {
                const selectable = isSelectablePermission(permission);
                const availability = permissionAvailability(permission);
                const requirement = permissionRequirementLabel(permission);
                const id = `permission-${permission.key}`;
                return (
                  <li className="flex items-start gap-3" key={permission.key}>
                    <input
                      checked={selected.includes(permission.key)}
                      className="mt-1 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-950 text-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:opacity-60"
                      disabled={!selectable}
                      id={id}
                      name="permissions"
                      onChange={(event) => toggle(permission.key, event.target.checked)}
                      type="checkbox"
                      value={permission.key}
                    />
                    <span className="min-w-0">
                      <label className="block text-sm text-slate-100" htmlFor={id}>
                        {permission.label}
                      </label>
                      <span className="mt-0.5 block text-xs text-slate-400">
                        {permission.key} · {permissionAvailabilityLabel(availability)}
                      </span>
                      {requirement ? (
                        <span className="mt-0.5 block text-xs text-slate-300">{requirement}</span>
                      ) : null}
                      {permission.limitation ? (
                        <span className="mt-0.5 block text-xs text-slate-300">
                          {permission.limitation}
                        </span>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        ))}
      </fieldset>

      {uncertain ? (
        <div
          aria-live="polite"
          className="rounded-lg border border-amber-800 bg-amber-950/40 px-4 py-3 text-sm text-amber-100"
          role="status"
        >
          <p>{state.message}</p>
          <p className="mt-2">
            This form will not send another request. Check whether the role exists
            before you start again.
          </p>
          <Link
            className="mt-2 inline-block text-sm font-semibold text-emerald-300 underline"
            href={roleListHref(organizationId)}
          >
            Check roles
          </Link>
        </div>
      ) : state.message ? (
        <p
          aria-live="polite"
          className="rounded-lg border border-rose-800 bg-rose-950/50 px-4 py-3 text-sm text-rose-100"
          role="alert"
        >
          {state.message}
        </p>
      ) : null}
      <button className={FORM_SUBMIT_CLASS} disabled={blocked} type="submit">
        {pending
          ? "Creating role…"
          : uncertain
            ? "Check roles before creating again"
            : "Create role"}
      </button>
    </form>
  );
}
