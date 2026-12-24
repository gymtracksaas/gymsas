"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { WorkspaceLink as Link, useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import { useActionState, useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { CreateStaffAction, CreateStaffState } from "../actions";
import { STAFF_CREATION_UNKNOWN_MESSAGE } from "../contracts";
import { loadStaffRoleOptions } from "../role-options";
import { UNKNOWN_PERMISSION_LABEL, type StaffRolePage } from "../../roles/contracts";
import { PRIMARY_ACTION_CLASS } from "@/components/actions";
import type { CreatedStaffSummary } from "./staff-created-dialog";
import { StaffResultMessage } from "./staff-result-message";
import { useInvalidatingAction, useViewData } from "@/lib/view-data/view-data-context";

const initial: CreateStaffState = { message: null };
const ROLE_OPTIONS_FRESH_MS = 300_000;
const ROLE_OPTIONS_FILTERS = { limit: 100, offset: 0 };
const FIELD_CLASS = "min-h-11 rounded-lg border border-border bg-background px-3 py-2 aria-invalid:border-danger-foreground";
const INLINE_LINK_CLASS =
  "font-medium text-primary underline decoration-primary/60 underline-offset-2 transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

type RoleOptions =
  | { status: "loading" }
  | { status: "ready"; page: StaffRolePage }
  | { status: "failed"; denied: boolean };

function isStaffRolePage(value: unknown): value is StaffRolePage {
  return typeof value === "object" && value !== null && "items" in value && Array.isArray(value.items)
    && "catalog" in value && typeof value.catalog === "object" && value.catalog !== null;
}

const shouldInvalidateStaffRoles = (result: CreateStaffState) =>
  Boolean(result.created) || result.outcomeUnknown === true;

const entry = (data: FormData, name: string) => {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
};

const unconfirmedCreation = (data: FormData): CreateStaffState => ({
  message: STAFF_CREATION_UNKNOWN_MESSAGE,
  outcomeUnknown: true,
  displayName: entry(data, "displayName"),
  email: entry(data, "email"),
  customRoleId: entry(data, "customRoleId"),
  siteIds: data.getAll("siteIds").filter((value): value is string => typeof value === "string"),
  idempotencyKey: entry(data, "idempotencyKey"),
});

export function CreateStaffForm({
  action, organizationId, sites, sessionRevision, onBusyChange, onCancel, onCreated,
}: {
  action: CreateStaffAction;
  organizationId: string;
  sites: { id: string; name: string }[];
  sessionRevision: string | null;
  onBusyChange: (busy: boolean) => void;
  onCancel: () => void;
  onCreated: (created: CreatedStaffSummary) => void;
}) {
  const invalidatingAction = useInvalidatingAction(action, "role-changed", shouldInvalidateStaffRoles);
  const confirmedAction = useCallback(async (previous: CreateStaffState, data: FormData) => {
    try {
      return await invalidatingAction(previous, data);
    } catch (error) {
      unstable_rethrow(error);
      if (unstable_isUnrecognizedActionError(error)) throw error;
      return unconfirmedCreation(data);
    }
  }, [invalidatingAction]);
  const [state, formAction, pending] = useActionState(confirmedAction, initial);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const { read } = useViewData();
  const [roleOptions, setRoleOptions] = useState<RoleOptions>({ status: "loading" });
  const request = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const guard = useSurroundingUnsavedChanges();
  const track = guard?.track;
  const saved = guard?.saved;
  const attachForm = useCallback((form: HTMLFormElement | null) => {
    formRef.current = form;
    return track?.(form);
  }, [track]);

  function readRoles() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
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
      if (controller.signal.aborted) return;
      setRoleOptions({ status: "failed", denied: error instanceof Error && error.message === "denied" });
    });
  }
  const retryRoles = () => {
    setRoleOptions({ status: "loading" });
    readRoles();
  };
  const startRoles = useEffectEvent(readRoles);
  useEffect(() => {
    startRoles();
    return () => request.current?.abort();
  }, []);
  const reportBusy = useEffectEvent(onBusyChange);
  useEffect(() => reportBusy(pending), [pending]);
  const [roleId, setRoleId] = useState("");
  const [selectedSites, setSelectedSites] = useState<string[]>([]);
  const handledResult = useRef<CreateStaffState | null>(null);
  const [seenResult, setSeenResult] = useState(state);
  const [resultCount, setResultCount] = useState(0);
  if (seenResult !== state) {
    setSeenResult(state);
    setResultCount(resultCount + 1);
  }
  const submitted = useRef<{ customRoleId: string; roleName: string; siteNames: string[] } | null>(null);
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

  const showCreated = useEffectEvent((result: NonNullable<CreateStaffState["created"]>) => {
    const snapshot = submitted.current;
    const roleName = snapshot?.customRoleId === result.customRoleId && snapshot.roleName
      ? snapshot.roleName
      : roles.find((role) => role.id === result.customRoleId)?.name ?? catalog?.cashierPreset?.name ?? "Rôle choisi";
    const siteNames = snapshot?.customRoleId === result.customRoleId
      ? snapshot.siteNames
      : result.siteIds.map((id) => sites.find((site) => site.id === id)?.name ?? "Site indisponible");
    onCreated({ displayName: result.displayName, email: result.email, roleName, siteNames });
  });
  useEffect(() => {
    if (handledResult.current === state) return;
    handledResult.current = state;
    if (!state.created) {
      if (state.customRoleId !== undefined) restoreSelection();
      if (state.field) formRef.current?.querySelector<HTMLElement>(`[name="${state.field}"]`)?.focus();
      return;
    }
    saved?.();
    showCreated(state.created);
  }, [state, saved]);

  const name = state.displayName ?? "";
  const email = state.email ?? "";
  const preset = roleId === "cashier" ? catalog?.cashierPreset : undefined;
  const permissions = preset?.permissionKeys.map(key => catalog?.items.find(item => item.key === key));
  const existing = preset && roles.find(role => role.name.trim().toLowerCase() === preset.name.toLowerCase());
  const conflict = existing && preset && (existing.permissions.length !== preset.permissionKeys.length ||
    preset.permissionKeys.some(key => !existing.permissions.includes(key)));
  const unavailable = permissions?.some(item => !item?.grantable || !item.activated || !item.implemented);

  const issue = (field: NonNullable<CreateStaffState["field"]>) => state.field === field
    ? { "aria-invalid": true, "aria-describedby": "staff-create-issue" }
    : {};

  return (
    <form
      ref={attachForm}
      action={formAction}
      aria-busy={pending}
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={(event) => {
        if (pending) {
          event.preventDefault();
          return;
        }
        const select = formRef.current?.querySelector<HTMLSelectElement>('select[name="customRoleId"]');
        const roleName = (select?.selectedOptions[0]?.textContent ?? "").replace(/ \(prédéfini\)$/, "");
        submitted.current = {
          customRoleId: roleId,
          roleName,
          siteNames: sites.filter((site) => selectedSites.includes(site.id)).map((site) => site.name),
        };
      }}
    >
      <input name="organizationId" type="hidden" value={organizationId} />
      <input name="idempotencyKey" type="hidden" value={state.idempotencyKey ?? idempotencyKey} />
      <label className="grid gap-1 text-sm">Nom
        <input {...issue("displayName")} autoComplete="name" className={FIELD_CLASS} defaultValue={name} maxLength={120} name="displayName" required />
      </label>
      <label className="grid gap-1 text-sm">E-mail
        <input {...issue("email")} autoComplete="email" className={FIELD_CLASS} defaultValue={email} name="email" type="email" required />
      </label>
      <label className="grid gap-1 text-sm sm:col-span-2">Rôle personnalisé
        <NativeSelect aria-invalid={state.field === "customRoleId" || undefined} aria-describedby={state.field === "customRoleId" ? "staff-role-status staff-create-issue" : "staff-role-status"} aria-busy={roleOptions.status === "loading"} className={FIELD_CLASS} value={roleId} onChange={event => setRoleId(event.target.value)} name="customRoleId" required>
          <option value="" disabled>{roleOptions.status === "loading" ? "Chargement des rôles…" : "Choisissez un rôle"}</option>
          {catalog?.cashierPreset && <option value="cashier">{catalog.cashierPreset.name} (prédéfini)</option>}
          {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
        </NativeSelect>
      </label>
      <div className="sm:col-span-2" id="staff-role-status">
        {roleOptions.status === "loading" ? <p className="text-sm text-muted-foreground" role="status">Chargement des rôles personnalisés…</p> : null}
        {roleOptions.status === "failed" ? (
          <p className="flex flex-wrap items-center gap-3 text-sm text-warning-foreground" role="status">
            {roleOptions.denied ? "Votre accès actuel ne permet pas de voir les rôles personnalisés. Rechargez la page Équipe." : "Les rôles personnalisés sont indisponibles pour le moment."}
            {roleOptions.denied ? null : <Button size="operational" type="button" variant="outline" onClick={retryRoles}>Réessayer le chargement des rôles</Button>}
          </p>
        ) : null}
        {roleOptions.status === "ready" && roles.length === 0 && !catalog?.cashierPreset ? (
          <p className="text-sm text-muted-foreground">Créez d’abord un rôle personnalisé dans <Link className={INLINE_LINK_CLASS} href={`/dashboard/roles?organization=${encodeURIComponent(organizationId)}`} prefetch={false}>Rôles</Link>.</p>
        ) : null}
      </div>
      {preset && <section className="grid gap-1 sm:col-span-2" aria-label="Autorisations du rôle Caissier">
        <p>Inscrire des membres, renouveler les abonnements, encaisser et remettre des reçus sur les sites attribués.</p>
        <ul>{preset.permissionKeys.map((key, index) => {
          const item = permissions?.[index];
          return <li key={key}>{item?.label ?? UNKNOWN_PERMISSION_LABEL}{key === "periods.generate" && " — Permet de créer la période à régler lors d’une inscription ou d’un renouvellement."}
            {(!item?.grantable || !item.activated || !item.implemented) && " (indisponible)"}</li>;
        })}</ul>
        {conflict && <p role="alert">Un rôle Caissier existe déjà avec d’autres autorisations.</p>}
      </section>}
      <fieldset className="grid gap-2 sm:col-span-2">
        <legend className="text-sm font-semibold">Accès aux sites actifs</legend>
        <p className="text-sm text-muted-foreground">{preset ? "Choisissez au moins un site actif." : "Choisissez les sites. Si aucun site n’est coché, la personne n’a accès à aucun site. Les autorisations sur les formules restent valables pour toute la salle."}</p>
        {sites.map((site) => (
          <label className="flex min-h-11 items-center gap-2 text-sm break-words" key={site.id}>
            <input checked={selectedSites.includes(site.id)} onChange={event => setSelectedSites(event.target.checked ? [...selectedSites, site.id] : selectedSites.filter(id => id !== site.id))} name="siteIds" type="checkbox" value={site.id} />{site.name}
          </label>
        ))}
        {sites.length === 0 ? <p className="text-sm text-muted-foreground">Aucun site actif.</p> : null}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button variant="unstyled" className={PRIMARY_ACTION_CLASS} disabled={pending || !roleId || Boolean(preset && (unavailable || conflict || !selectedSites.length))} type="submit">
          {pending ? "Création…" : state.outcomeUnknown ? "Vérifier et réessayer sans doublon" : "Créer le compte"}
        </Button>
        <Button size="operational" type="button" variant="outline" disabled={pending} onClick={onCancel}>Annuler</Button>
        <p className="text-xs text-muted-foreground">Un mot de passe temporaire est envoyé par le canal prévu. Il n’est jamais affiché ici.</p>
      </div>
      {state.message ? (
        <StaffResultMessage
          className="sm:col-span-2"
          focusOnMount={!state.field}
          id="staff-create-issue"
          key={resultCount}
          message={state.message}
          tone={state.outcomeUnknown ? "warning" : "error"}
        />
      ) : null}
    </form>
  );
}
