"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { WorkspaceLink as Link } from "@/components/unsaved-changes";
import { useActionState, useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { CreateStaffAction, CreateStaffState } from "../actions";
import { loadStaffRoleOptions } from "../role-options";
import { UNKNOWN_PERMISSION_LABEL, type StaffRolePage } from "../../roles/contracts";
import { SECONDARY_ACTION_CLASS } from "@/components/actions";
import { DiscardChangesDialog, useSurroundingUnsavedChanges, useUnsavedChanges } from "@/components/unsaved-changes";
import { StaffCreatedDialog, type CreatedStaffSummary } from "./staff-created-dialog";
import { StaffResultMessage } from "./staff-result-message";
import { useInvalidatingAction, useViewData } from "@/lib/view-data/view-data-context";

const initial: CreateStaffState = { message: null };
const ROLE_OPTIONS_FRESH_MS = 300_000;
const ROLE_OPTIONS_FILTERS = { limit: 100, offset: 0 };
const INLINE_LINK_CLASS =
  "font-medium text-primary underline decoration-primary/60 underline-offset-2 transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

type RoleOptions =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; page: StaffRolePage }
  | { status: "failed"; denied: boolean };

function isStaffRolePage(value: unknown): value is StaffRolePage {
  return typeof value === "object" && value !== null && "items" in value && Array.isArray(value.items)
    && "catalog" in value && typeof value.catalog === "object" && value.catalog !== null;
}

const shouldInvalidateStaffRoles = (result: CreateStaffState) =>
  Boolean(result.created) || result.outcomeUnknown === true;

export function CreateStaffForm({
  action, organizationId, sites, idempotencyKey, sessionRevision,
}: {
  action: CreateStaffAction;
  organizationId: string;
  sites: { id: string; name: string }[];
  idempotencyKey: string;
  sessionRevision: string | null;
}) {
  const invalidatingAction = useInvalidatingAction(action, "role-changed", shouldInvalidateStaffRoles);
  const [state, formAction, pending] = useActionState(invalidatingAction, initial);
  const { read } = useViewData();
  const [roleOptions, setRoleOptions] = useState<RoleOptions>({ status: "idle" });
  const requested = useRef(false);
  const request = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const surrounding = useSurroundingUnsavedChanges();
  const own = useUnsavedChanges();
  const guard = surrounding ?? own;
  const { track, saved } = guard;
  const attachForm = useCallback((form: HTMLFormElement | null) => {
    formRef.current = form;
    return track(form);
  }, [track]);
  useEffect(() => () => request.current?.abort(), []);

  function loadRoles(quiet = false) {
    requested.current = true;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (!quiet) setRoleOptions({ status: "loading" });
    void read({
      organizationId,
      resource: "role-options",
      filters: ROLE_OPTIONS_FILTERS,
      freshForMs: ROLE_OPTIONS_FRESH_MS,
      guard: isStaffRolePage,
      signal: controller.signal,
      load: async () => {
        const result = await loadStaffRoleOptions(organizationId, sessionRevision);
        if (result.kind !== "ready") throw new Error(result.kind);
        return result.page;
      },
    }).then(({ data }) => {
      if (!controller.signal.aborted) setRoleOptions({ status: "ready", page: data });
    }, (error: unknown) => {
      if (controller.signal.aborted || quiet) return;
      setRoleOptions({ status: "failed", denied: error instanceof Error && error.message === "denied" });
    });
  }
  const [roleId, setRoleId] = useState("");
  const [selectedSites, setSelectedSites] = useState<string[]>([]);
  const [popup, setPopup] = useState<CreatedStaffSummary | null>(null);
  const handledResult = useRef<CreateStaffState | null>(null);
  const [seenResult, setSeenResult] = useState(state);
  const [resultCount, setResultCount] = useState(0);
  if (seenResult !== state) {
    setSeenResult(state);
    setResultCount(resultCount + 1);
  }
  const submitted = useRef<{ customRoleId: string; roleName: string; siteNames: string[] } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const roles = roleOptions.status === "ready" ? roleOptions.page.items : [];
  const catalog = roleOptions.status === "ready" ? roleOptions.page.catalog : null;
  const restoreSelection = useEffectEvent(() => {
    const customRoleId = roleId;
    const siteIds = selectedSites;
    const form = formRef.current;
    const select = form?.querySelector<HTMLSelectElement>('select[name="customRoleId"]');
    if (select) select.value = customRoleId;
    for (const box of form?.querySelectorAll<HTMLInputElement>('input[name="siteIds"]') ?? []) {
      box.checked = siteIds.includes(box.value);
    }
  });

  const refreshRoles = useEffectEvent(() => loadRoles(true));
  const showCreated = useEffectEvent((result: NonNullable<CreateStaffState["created"]>) => {
    const snapshot = submitted.current;
    const roleName = snapshot?.customRoleId === result.customRoleId && snapshot.roleName
      ? snapshot.roleName
      : roles.find((role) => role.id === result.customRoleId)?.name ?? catalog?.cashierPreset?.name ?? "Selected role";
    const siteNames = snapshot?.customRoleId === result.customRoleId
      ? snapshot.siteNames
      : result.siteIds.map((id) => sites.find((site) => site.id === id)?.name ?? "Unavailable site");
    setPopup({ displayName: result.displayName, email: result.email, roleName, siteNames });
    setRoleId("");
    setSelectedSites([]);
  });
  useEffect(() => {
    if (handledResult.current === state) return;
    handledResult.current = state;
    if (!state.created) {
      if (state.customRoleId !== undefined) restoreSelection();
      return;
    }
    saved();
    showCreated(state.created);
    if (requested.current) refreshRoles();
  }, [state, saved]);

  const closePopup = () => {
    setPopup(null);
    requestAnimationFrame(() => nameRef.current?.focus());
  };
  const clearForm = () => {
    const form = formRef.current;
    form?.reset();
    for (const field of form?.querySelectorAll<HTMLInputElement>('input[name="displayName"], input[name="email"]') ?? []) {
      field.value = "";
    }
    setRoleId("");
    setSelectedSites([]);
  };
  const name = state.displayName ?? "";
  const email = state.email ?? "";
  const preset = roleId === "cashier" ? catalog?.cashierPreset : undefined;
  const permissions = preset?.permissionKeys.map(key => catalog?.items.find(item => item.key === key));
  const existing = preset && roles.find(role => role.name.trim().toLowerCase() === preset.name.toLowerCase());
  const conflict = existing && preset && (existing.permissions.length !== preset.permissionKeys.length ||
    preset.permissionKeys.some(key => !existing.permissions.includes(key)));
  const unavailable = permissions?.some(item => !item?.grantable || !item.activated || !item.implemented);

  const ensureRoles = () => {
    if (!requested.current) loadRoles();
  };
  const loadFocusedOnMount = useEffectEvent(() => {
    if (!requested.current && formRef.current?.contains(document.activeElement)) loadRoles();
  });
  useEffect(() => {
    loadFocusedOnMount();
  }, []);

  return (
    <>
    <form
      ref={attachForm}
      action={formAction}
      aria-busy={pending}
      className="grid gap-4 sm:grid-cols-2"
      onFocusCapture={ensureRoles}
      onPointerDownCapture={ensureRoles}
      onSubmit={(event) => {
        if (pending) {
          event.preventDefault();
          return;
        }
        const select = formRef.current?.querySelector<HTMLSelectElement>('select[name="customRoleId"]');
        const roleName = (select?.selectedOptions[0]?.textContent ?? "").replace(/ \(preset\)$/, "");
        submitted.current = {
          customRoleId: roleId,
          roleName,
          siteNames: sites.filter((site) => selectedSites.includes(site.id)).map((site) => site.name),
        };
      }}
    >
      <input name="organizationId" type="hidden" value={organizationId} />
      <input name="idempotencyKey" type="hidden" value={state.idempotencyKey ?? idempotencyKey} />
      <label className="grid gap-1 text-sm">Name
        <input ref={nameRef} autoComplete="name" className="rounded-lg border border-border bg-background px-3 py-2" defaultValue={name} maxLength={120} name="displayName" required />
      </label>
      <label className="grid gap-1 text-sm">Email
        <input autoComplete="email" className="rounded-lg border border-border bg-background px-3 py-2" defaultValue={email} name="email" type="email" required />
      </label>
      <label className="grid gap-1 text-sm sm:col-span-2">Custom role
        <NativeSelect aria-describedby="staff-role-status" aria-busy={roleOptions.status === "loading"} className="rounded-lg border border-border bg-background px-3 py-2" value={roleId} onChange={event => setRoleId(event.target.value)} name="customRoleId" required>
          <option value="" disabled>{roleOptions.status === "loading" ? "Loading roles…" : "Select one role"}</option>
          {catalog?.cashierPreset && <option value="cashier">{catalog.cashierPreset.name} (preset)</option>}
          {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
        </NativeSelect>
      </label>
      <div className="sm:col-span-2" id="staff-role-status">
        {roleOptions.status === "idle" ? <p className="text-sm text-muted-foreground">Roles load when you start this form.</p> : null}
        {roleOptions.status === "loading" ? <p className="text-sm text-muted-foreground" role="status">Loading custom roles…</p> : null}
        {roleOptions.status === "failed" ? (
          <p className="flex flex-wrap items-center gap-3 text-sm text-warning-foreground" role="status">
            {roleOptions.denied ? "Custom roles are not available for your current access. Reload Staff." : "Custom roles are unavailable right now."}
            {roleOptions.denied ? null : <Button type="button" variant="outline" onClick={() => loadRoles()}>Retry loading roles</Button>}
          </p>
        ) : null}
        {roleOptions.status === "ready" && roles.length === 0 && !catalog?.cashierPreset ? (
          <p className="text-sm text-muted-foreground">Create a custom role first in <Link className={INLINE_LINK_CLASS} href={`/dashboard/roles?organization=${encodeURIComponent(organizationId)}`} prefetch={false}>Roles</Link>.</p>
        ) : null}
      </div>
      {preset && <section className="grid gap-1 sm:col-span-2" aria-label="Caissier permissions">
        <p>Register and renew memberships, collect cash and issue receipts at assigned sites.</p>
        <ul>{preset.permissionKeys.map((key, index) => {
          const item = permissions?.[index];
          return <li key={key}>{item?.label ?? UNKNOWN_PERMISSION_LABEL}{key === "periods.generate" && " — Permet de créer la période à régler lors d’une inscription ou d’un renouvellement."}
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
        <Button type="button" variant="outline" disabled={pending} onClick={() => guard.run(clearForm)}>Cancel</Button>
        <p className="text-xs text-muted-foreground">A temporary credential is sent through the approved delivery flow and is never shown here.</p>
      </div>
      {state.message ? (
        <StaffResultMessage
          className="sm:col-span-2"
          focusOnMount
          key={resultCount}
          message={state.message}
          tone={state.outcomeUnknown ? "warning" : "error"}
        />
      ) : null}
    </form>
    {popup ? (
      <StaffCreatedDialog
        created={popup}
        onClose={closePopup}
        onCreateAnother={closePopup}
        open
      />
    ) : null}
    {surrounding ? null : <DiscardChangesDialog guard={own} />}
    </>
  );
}
