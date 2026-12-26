"use client";

import { useDialogAction } from "../../_components/form-outcome";

import { Button } from "@/components/ui/button";
import Link from "next/link";
import { useActionState, useState } from "react";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import { useInvalidatingAction } from "@/lib/view-data/view-data-context";
import {
  EMPTY_ROLE_FORM_STATE,
  isSelectablePermission,
  permissionAvailability,
  permissionGroupsOf,
  permissionRequirementLabel,
  roleListHref,
  type PermissionAvailability,
  type RoleFormAction,
  type StaffRolePermissionCatalog,
} from "../contracts";

const AVAILABILITY_LABELS: Record<PermissionAvailability, string> = {
  "owner-only": "Réservée au propriétaire",
  unavailable: "Indisponible",
  "not-activated": "Peut être choisie · Accès indisponible",
  active: "Disponible",
};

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
  const invalidatingAction = useInvalidatingAction(action, "role-changed");
  const submitAction = useDialogAction(invalidatingAction, { title: "Rôle créé", another: "Créer un autre rôle", view: "Voir le rôle" });
  const [state, formAction, pending] = useActionState(
    submitAction,
    EMPTY_ROLE_FORM_STATE,
  );
  const [name, setName] = useState("");
  const track = useSurroundingUnsavedChanges()?.track;
  const [selected, setSelected] = useState<string[]>([]);
  const groups = permissionGroupsOf(catalog);
  const labels = new Map(catalog.items.map(({ key, label }) => [key, label]));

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
    <form ref={track} action={formAction} aria-busy={pending} className="space-y-6">
      <input name="organizationId" type="hidden" value={organizationId} />
      <div>
        <label className="block text-sm font-medium text-foreground" htmlFor="name">
          Nom du rôle
        </label>
        <input
          aria-describedby="name-hint"
          autoComplete="off"
          className="mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 sm:text-sm"
          disabled={blocked}
          id="name"
          maxLength={60}
          name="name"
          onChange={(event) => setName(event.target.value)}
          required
          type="text"
          value={name}
        />
        <p className="mt-2 text-xs text-muted-foreground" id="name-hint">
          60 caractères au maximum. Le nom doit être unique dans cette salle. « Owner » et « platform_admin » sont réservés et ne peuvent pas être utilisés.
        </p>
      </div>

      <fieldset className="space-y-5 border-0 p-0" disabled={blocked}>
        <legend className="text-sm font-medium text-foreground">Autorisations</legend>
        <p className="text-xs text-muted-foreground">
          Choisissez les autorisations nécessaires à ce rôle, avec celles indiquées comme requises.
        </p>
        {groups.map((group) => (
          <fieldset className="rounded-xl border border-border bg-card p-4" key={group.group}>
            <legend className="px-1 text-sm font-semibold text-foreground">{group.group}</legend>
            <ul className="space-y-3">
              {group.permissions.map((permission) => {
                const selectable = isSelectablePermission(permission);
                const availability = permissionAvailability(permission);
                const requirement = permissionRequirementLabel(permission, labels);
                const id = `permission-${permission.key}`;
                return (
                  <li className="flex items-start gap-3" key={permission.key}>
                    <input
                      aria-describedby={`${id}-description`}
                      checked={selected.includes(permission.key)}
                      className="mt-1 h-4 w-4 shrink-0 rounded border-border bg-background text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                      disabled={!selectable}
                      id={id}
                      name="permissions"
                      onChange={(event) => toggle(permission.key, event.target.checked)}
                      type="checkbox"
                      value={permission.key}
                    />
                    <span className="min-w-0">
                      <label className="block text-sm text-foreground" htmlFor={id}>
                        {permission.label}
                      </label>
                      <span className="mt-0.5 block space-y-0.5 text-xs" id={`${id}-description`}>
                        {permission.explanation ? (
                          <span className="block text-foreground/80">{permission.explanation}</span>
                        ) : null}
                        <span className="block text-muted-foreground">{AVAILABILITY_LABELS[availability]}</span>
                        {requirement ? <span className="block text-foreground/80">{requirement}</span> : null}
                        {permission.limitation ? (
                          <span className="block text-muted-foreground">{permission.limitation}</span>
                        ) : null}
                      </span>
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
          className="rounded-lg border border-warning-border bg-warning/40 px-4 py-3 text-sm text-warning-foreground"
          role="status"
        >
          <p>{state.message}</p>
          <p className="mt-2">
            Ce formulaire n’enverra pas d’autre demande. Vérifiez si le rôle existe avant de recommencer.
          </p>
          <Link
            className="mt-2 inline-block text-sm font-semibold text-primary underline"
            href={roleListHref(organizationId)}
            prefetch={false}
          >
            Vérifier les rôles
          </Link>
        </div>
      ) : state.message ? (
        <p
          aria-live="polite"
          className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground"
          role="alert"
        >
          {state.message}
        </p>
      ) : null}
      <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={blocked} type="submit">
        {pending
          ? "Création du rôle…"
          : uncertain
            ? "Vérifiez les rôles avant de recommencer"
            : "Créer le rôle"}
      </Button>
    </form>
  );
}
