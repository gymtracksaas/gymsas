import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { permissionInFrench } from "./permission-words.ts";

/**
 * Owner role-directory contracts (GYM-82).
 *
 * A role is a definition: a name, the catalogue version it was authored
 * against and the permission keys stored on it. Nothing here assigns a role to
 * a staff member; assigned-role editing is GYM-84's surface.
 *
 * `permissions` are the *stored* keys. They are not "effective" permissions:
 * a stored key only grants access once its action is implemented by a route
 * and activated for the deployment. The catalogue metadata carries those two
 * states separately, so the UI can never present a stored key as a working
 * permission.
 */
export interface StaffRoleDefinition {
  id: string;
  organizationId: string;
  name: string;
  catalogVersion: number;
  /** Stored catalogue keys, sorted. */
  permissions: string[];
  createdAt: string;
}

export interface StaffRolePage {
  items: StaffRoleDefinition[];
  limit: number;
  offset: number;
  hasMore: boolean;
  catalog: StaffRolePermissionCatalog;
}

export interface StaffRoleDetail extends StaffRoleDefinition {
  catalog: StaffRolePermissionCatalog;
}

export interface StaffRoleEditPreview {
  roleId: string;
  organizationId: string;
  sourceRevision: number;
  proposedPermissions: string[];
  added: string[];
  removed: string[];
  affectedCount: number;
  affectedStaff: Array<{ membershipId: string; siteIds: string[] }>;
  intent: string;
  expiresAt: string;
}

export function validateStaffRoleEditPreview(value: unknown, organizationId: string, roleId: string): StaffRoleEditPreview {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid role edit preview");
  const record = value as Record<string, unknown>;
  if (record.organizationId !== organizationId || record.roleId !== roleId || !Number.isInteger(record.sourceRevision) || (record.sourceRevision as number) < 1 ||
      !Array.isArray(record.proposedPermissions) || !record.proposedPermissions.every(text) ||
      !Array.isArray(record.added) || !record.added.every(text) || !Array.isArray(record.removed) || !record.removed.every(text) ||
      !Number.isInteger(record.affectedCount) || !Array.isArray(record.affectedStaff) || record.affectedCount !== record.affectedStaff.length ||
      !text(record.intent) || !UUID.test(record.intent) || !validTimestamp(record.expiresAt)) throw new Error("Invalid role edit preview");
  const proposed = record.proposedPermissions as string[];
  const added = record.added as string[];
  const removed = record.removed as string[];
  if (new Set(proposed).size !== proposed.length || new Set(added).size !== added.length ||
      new Set(removed).size !== removed.length || added.some((key) => !proposed.includes(key))) {
    throw new Error("Invalid role edit diff");
  }
  const affectedStaff = record.affectedStaff.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Invalid affected staff");
    const staff = entry as Record<string, unknown>;
    if (!text(staff.membershipId) || !UUID.test(staff.membershipId) ||
        !Array.isArray(staff.siteIds) || !staff.siteIds.every((siteId) => text(siteId) && UUID.test(siteId))) throw new Error("Invalid affected staff");
    return { membershipId: staff.membershipId, siteIds: staff.siteIds as string[] };
  });
  return { roleId, organizationId, sourceRevision: record.sourceRevision as number, proposedPermissions: proposed,
    added, removed, affectedCount: record.affectedCount as number,
    affectedStaff, intent: record.intent, expiresAt: record.expiresAt };
}

export interface StaffRolePermission {
  key: string;
  label: string;
  group: string;
  boundary: "site" | "organization";
  grantable: boolean;
  /** An implemented route binds this action today. */
  implemented: boolean;
  /** This deployment activates the action for custom roles. */
  activated: boolean;
  /**
   * The other catalogue keys the operation needs at request time. The server
   * publishes them with the catalogue, so the browser keeps no second
   * registry of them.
   */
  requires: string[];
  /**
   * A truthful limit of the operation, or null when it has none.
   */
  limitation: string | null;
  explanation: string | null;
}

export interface StaffRolePermissionCatalog {
  catalogVersion: number;
  items: StaffRolePermission[];
  cashierPreset?: { name: string; permissionKeys: string[] };
}

/**
 * The role form's state and action shape.
 *
 * They live here, in an ordinary module, because a `"use server"` file may
 * only export runtime async functions: the initial form state and the action
 * signature are ordinary values and types, not server actions.
 */
export interface RoleFormState {
  message: string | null;
  /**
   * The outcome of the last submission is unresolved: the request may or may
   * not have reached the API. The form blocks another submission until the
   * Owner has checked the role directory and starts again deliberately.
   */
  outcomeUnknown?: boolean;
  /**
   * The values the last submission carried. They are preserved so an
   * unresolved outcome shows exactly what was attempted, and so a recoverable
   * failure never costs the Owner the name or the selection they typed.
   */
  name?: string;
  permissions?: string[];
}

export type RoleFormAction = (
  state: RoleFormState,
  data: FormData,
) => Promise<RoleFormState>;

/** The state of a role form that has not been submitted yet. */
export const EMPTY_ROLE_FORM_STATE: RoleFormState = { message: null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const text = (value: unknown): value is string => typeof value === "string";

function validTimestamp(value: unknown): value is string {
  return (
    text(value) &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

export const validateStaffRole: ResponseValidator<StaffRoleDefinition> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid staff role");
  }
  const record = value as Record<string, unknown>;
  if (
    !text(record.id) ||
    !UUID.test(record.id) ||
    !text(record.organizationId) ||
    !UUID.test(record.organizationId) ||
    !text(record.name) ||
    record.name.trim().length === 0 ||
    typeof record.catalogVersion !== "number" ||
    !Number.isInteger(record.catalogVersion) ||
    record.catalogVersion < 1 ||
    !Array.isArray(record.permissions) ||
    !record.permissions.every((key) => text(key) && key.trim().length > 0) ||
    !validTimestamp(record.createdAt)
  ) {
    throw new Error("Invalid staff role");
  }
  return {
    id: record.id,
    organizationId: record.organizationId,
    name: record.name,
    catalogVersion: record.catalogVersion,
    permissions: [...(record.permissions as string[])],
    createdAt: record.createdAt,
  } as StaffRoleDefinition;
};

export const validateStaffRolePage: ResponseValidator<StaffRolePage> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid staff role page");
  }
  const record = value as Record<string, unknown>;
  if (
    !Array.isArray(record.items) ||
    typeof record.limit !== "number" ||
    !Number.isInteger(record.limit) ||
    typeof record.offset !== "number" ||
    !Number.isInteger(record.offset) ||
    typeof record.hasMore !== "boolean"
  ) {
    throw new Error("Invalid staff role page");
  }
  return {
    items: record.items.map(validateStaffRole),
    limit: record.limit,
    offset: record.offset,
    hasMore: record.hasMore,
    catalog: validateStaffRolePermissionCatalog(record.catalog),
  };
};

export const validateStaffRolePermissionCatalog: ResponseValidator<StaffRolePermissionCatalog> = (
  value,
) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid permission catalogue");
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.catalogVersion !== "number" ||
    !Number.isInteger(record.catalogVersion) ||
    record.catalogVersion < 1 ||
    !Array.isArray(record.items)
  ) {
    throw new Error("Invalid permission catalogue");
  }
  const items: StaffRolePermission[] = [];
  for (const raw of record.items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Invalid permission catalogue");
    }
    const item = raw as Record<string, unknown>;
    if (
      !text(item.key) ||
      item.key.trim().length === 0 ||
      !text(item.label) ||
      item.label.trim().length === 0 ||
      !text(item.group) ||
      item.group.trim().length === 0 ||
      (item.boundary !== "site" && item.boundary !== "organization") ||
      typeof item.grantable !== "boolean" ||
      typeof item.implemented !== "boolean" ||
      typeof item.activated !== "boolean" ||
      !Array.isArray(item.requires) ||
      !item.requires.every((key) => text(key) && key.trim().length > 0) ||
      (item.limitation !== null && !text(item.limitation))
    ) {
      throw new Error("Invalid permission catalogue");
    }
    items.push({
      key: item.key,
      ...permissionInFrench({
        key: item.key,
        label: item.label,
        group: item.group,
        limitation: item.limitation as string | null,
      }),
      boundary: item.boundary,
      grantable: item.grantable,
      implemented: item.implemented,
      activated: item.activated,
      requires: [...(item.requires as string[])],
    });
  }
  if (record.cashierPreset === undefined) return { catalogVersion: record.catalogVersion, items };
  const preset: unknown = record.cashierPreset;
  if (!preset || typeof preset !== "object" || !("name" in preset) ||
      !text(preset.name) || !preset.name.trim() || !("permissionKeys" in preset) ||
      !Array.isArray(preset.permissionKeys) || !preset.permissionKeys.every(text) ||
      preset.permissionKeys.length === 0 ||
      new Set(preset.permissionKeys).size !== preset.permissionKeys.length) {
    throw new Error("Invalid cashier role preset");
  }
  return { catalogVersion: record.catalogVersion, items, cashierPreset: {
    name: preset.name,
    permissionKeys: [...preset.permissionKeys],
  } };
};

export function staffRoleResponseValidator(
  organizationId: string,
  expectedRoleId?: string,
): ResponseValidator<StaffRoleDefinition> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    const role = validateStaffRole(value);
    if (
      role.organizationId.toLowerCase() !== expectedOrganizationId ||
      (expectedRoleId && role.id.toLowerCase() !== expectedRoleId.toLowerCase())
    ) {
      throw new Error("Wrong role identity or organization");
    }
    return role;
  };
}

export function staffRoleDetailResponseValidator(
  organizationId: string,
  expectedRoleId?: string,
): ResponseValidator<StaffRoleDetail> {
  const validateRole = staffRoleResponseValidator(organizationId, expectedRoleId);
  return (value) => {
    const role = validateRole(value);
    return {
      ...role,
      catalog: validateStaffRolePermissionCatalog(
        (value as Record<string, unknown>).catalog,
      ),
    };
  };
}

export function staffRolePageResponseValidator(
  organizationId: string,
  limit: number,
  offset: number,
): ResponseValidator<StaffRolePage> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    const page = validateStaffRolePage(value);
    if (
      page.limit !== limit ||
      page.offset !== offset ||
      page.items.length > limit ||
      page.items.some((role) => role.organizationId.toLowerCase() !== expectedOrganizationId)
    ) {
      throw new Error("Invalid staff role page scope or bounds");
    }
    return page;
  };
}

/**
 * Why a permission can or cannot be stored on a new role.
 *
 * These are four different facts, and collapsing them would be dishonest:
 *  - `owner-only` — the catalogue never lets a custom role hold it;
 *  - `unavailable` — no implemented route binds it yet, so storing it would
 *    create a role that grants nothing;
 *  - `not-activated` — an implemented route binds it, but this deployment has
 *    not activated it for custom roles; the role may store it and it still
 *    grants nothing;
 *  - `active` — implemented and activated: the stored key grants access.
 */
export type PermissionAvailability =
  | "owner-only"
  | "unavailable"
  | "not-activated"
  | "active";

export function permissionAvailability(
  permission: StaffRolePermission,
): PermissionAvailability {
  if (!permission.grantable) return "owner-only";
  if (!permission.implemented) return "unavailable";
  return permission.activated ? "active" : "not-activated";
}

/** Only an implemented, grantable action may be stored on a new role. */
export function isSelectablePermission(permission: StaffRolePermission): boolean {
  return permission.grantable && permission.implemented;
}

export function permissionAvailabilityLabel(
  availability: PermissionAvailability,
): string {
  switch (availability) {
    case "owner-only":
      return "Réservée au propriétaire — ne peut pas être donnée à un rôle personnalisé.";
    case "unavailable":
      return "Pas encore disponible. Elle ne peut pas être donnée à un rôle.";
    case "not-activated":
      return "Pas encore disponible. Elle ne donne aucun accès pour le moment.";
    case "active":
      return "Disponible";
  }
}

export const UNKNOWN_PERMISSION_LABEL = "Cette autorisation n’est plus disponible";

export function permissionCountLabel(count: number): string {
  if (count === 0) return "Ce rôle ne donne aucun accès.";
  return count === 1 ? "1 autorisation" : `${count} autorisations`;
}

/**
 * What an action needs before it can be exercised.
 *
 * The prerequisites arrive with the catalogue, so the browser keeps no second
 * registry of them. They are information: they are shown next to the
 * checkbox, they never select a grant for the Owner, and they never make a
 * definition invalid — a role that stores a write without its read is stored
 * and the operation refuses it.
 */
export function permissionRequirementLabel(
  permission: StaffRolePermission,
  labels: ReadonlyMap<string, string>,
): string | null {
  if (permission.requires.length === 0) return null;
  const requirements = permission.requires.map(
    (key) => labels.get(key) ?? "une autre autorisation absente de la liste",
  );
  return `Nécessite : ${[...new Set(requirements)].join(", ")}`;
}

/** Group the catalogue for rendering, preserving the server's group order. */
export function permissionGroupsOf(
  catalog: StaffRolePermissionCatalog,
): Array<{ group: string; permissions: StaffRolePermission[] }> {
  const groups: Array<{ group: string; permissions: StaffRolePermission[] }> = [];
  for (const permission of catalog.items) {
    const existing = groups.find((entry) => entry.group === permission.group);
    if (existing) existing.permissions.push(permission);
    else groups.push({ group: permission.group, permissions: [permission] });
  }
  return groups;
}

/**
 * The Owner-only creation affordance. Organization-wide role management does
 * not need an assigned site, and an inactive organization is read-only.
 */
export function canCreateRole(organization: MeContextOrganization): boolean {
  return organization.role === "owner" && organization.status === "active";
}

export function validUuid(value: string | undefined): value is string {
  return value !== undefined && UUID.test(value);
}

/**
 * Why the create was refused.
 *
 * A refusal the web decided BEFORE dispatching is explained by the verified
 * context it holds, and the two reasons it can hold are different: a caller
 * who is not the gym Owner has no access to role administration at all, and
 * an Owner whose organization is not active has access but not a writable
 * organization.
 *
 * A refusal the API sent AFTER the request left the browser is NOT explained
 * by that context: the Owner membership may have been revoked between the
 * context being resolved and the request arriving, and the context cannot
 * show it. The web then says the access changed instead of naming a reason it
 * cannot prove.
 */
export function roleForbiddenMessage(
  organization: MeContextOrganization | undefined,
  dispatched: boolean,
): string {
  if (dispatched) {
    return "Votre accès à la gestion des rôles a changé depuis le chargement de cette page. Rechargez la page et réessayez.";
  }
  if (
    organization !== undefined &&
    organization.role === "owner" &&
    organization.status !== "active"
  ) {
    return "Cette salle est en lecture seule tant qu’elle n’est pas active : les rôles ne peuvent pas changer.";
  }
  return "Seul un propriétaire peut gérer les rôles.";
}

export function roleFailureMessage(failure: CustomerFailure): string {
  switch (failure) {
    case "unauthenticated":
      return "Votre session est terminée. Reconnectez-vous.";
    case "forbidden":
      return roleForbiddenMessage(undefined, false);
    case "validation":
      return "Vérifiez le nom et les autorisations du rôle, puis réessayez.";
    case "not-found":
      return "Ce rôle n’est pas disponible dans la salle choisie.";
    case "organization-inactive":
      return "Cette salle est en lecture seule tant qu’elle n’est pas active : les rôles ne peuvent pas changer.";
    case "conflict":
      return "Un rôle porte déjà ce nom dans cette salle.";
    case "uncertain-mutation":
      // The write may or may not have reached the API. A reload does not
      // prove it failed, so the Owner is sent to the role directory instead.
      return "Nous n’avons pas pu confirmer l’enregistrement du rôle. Vérifiez la liste des rôles avant de recommencer : le rôle existe peut-être déjà.";
    case "contract-error":
      return "Le service a renvoyé une réponse inattendue pour les rôles.";
    case "unavailable":
      return "La gestion des rôles est temporairement indisponible. Réessayez dans un instant.";
  }
}

export function roleListHref(organizationId: string, query = ""): string {
  return `/dashboard/roles?organization=${encodeURIComponent(organizationId)}${query}`;
}

export function roleDetailHref(roleId: string, organizationId: string): string {
  return `/dashboard/roles/${encodeURIComponent(roleId)}?organization=${encodeURIComponent(organizationId)}`;
}

export function roleCreateHref(organizationId: string): string {
  return `/dashboard/roles/new?organization=${encodeURIComponent(organizationId)}`;
}
