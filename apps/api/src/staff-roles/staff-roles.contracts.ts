import type { Page } from '../customer-domain/contracts/resources.js';
import type {
  PermissionBoundary,
  PermissionKey,
} from '../authorization/permission-catalog.js';

/**
 * Public shapes for the Owner role directory (GYM-82).
 *
 * A role is a *definition*: a name, the catalogue version it was authored
 * against and the permission keys stored on it. It is not an assignment: no
 * staff membership is created, paired or changed by this contract, and no
 * staff data is exposed here. Assigned-role editing is GYM-84's surface.
 *
 * `permissions` are the *stored* keys, sorted. "Stored" is deliberately not
 * "effective": a stored key only enables access once its action is both
 * implemented by a route and activated for the deployment. The role directory
 * reports the stored set and the catalogue metadata reports those two states
 * separately, so a stored key is never presented as a working permission.
 *
 * ## HTTP contract
 *
 * Unversioned, tenant-scoped routes. Every route requires a verified Supabase
 * JWT and a validated `X-Organization-Id` header that is resolved against the
 * live caller's Owner membership; the header never grants access. Every
 * response is `Cache-Control: private, no-store` and every error uses the
 * shared customer error envelope.
 *
 * | Route | Request | Success | Errors |
 * | --- | --- | --- | --- |
 * | `GET /staff-roles` | `?limit=` (1-100, default 25) and `?offset=` (0-100000, default 0); unknown or repeated parameters are rejected | `200` role page with the permission catalogue | `400` invalid query, `401` no identity, `403` not an Owner of that organization |
 * | `GET /staff-roles/permissions` | none | `200` permission catalogue metadata | `401`, `403` |
 * | `GET /staff-roles/{roleId}` | `roleId` is a canonical UUID | `200` one role definition with the permission catalogue | `400` malformed id, `401`, `403`, `404` unknown or foreign role |
 * | `POST /staff-roles` | body `{name, permissions}` exactly; unknown fields are rejected | `201` the created role definition with its stored keys | `400` invalid name/permissions/unknown field, `401`, `403`, `409` duplicate normalized name or inactive organization |
 *
 * A `403` is `FORBIDDEN`, a `400` is `VALIDATION_ERROR`, a `404` is
 * `NOT_FOUND`, a `409` is `BUSINESS_CONFLICT` (duplicate name) or
 * `ORGANIZATION_NOT_ACTIVE` (inactive or provisioning organization), and a
 * `500` is `INTERNAL_ERROR`. There is no `PATCH`, `PUT` or `DELETE` route:
 * role editing is GYM-84 and is not reachable from this module.
 */
export type StaffRoleDefinition = {
  id: string;
  organizationId: string;
  name: string;
  catalogVersion: number;
  /** Stored catalogue keys, sorted. */
  permissions: string[];
  createdAt: string;
};

export type StaffRolePage = Page<StaffRoleDefinition>;

export type StaffRoleListResponse = StaffRolePage & {
  catalog: StaffRolePermissionCatalog;
};

export type StaffRoleDetail = StaffRoleDefinition & {
  catalog: StaffRolePermissionCatalog;
};

export type StaffRoleEditPreview = {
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
};

/**
 * One catalogue action as the Owner role editor may see it.
 *
 * `GET /staff-roles/permissions` returns `{catalogVersion, items}` where each
 * item carries exactly these fields:
 *
 * - `key` — the canonical catalogue key (`permission-catalog.ts` is the only
 *   source; the browser never keeps its own registry).
 * - `label` and `group` — the human name and the group the checkbox is
 *   rendered under.
 * - `boundary` — `site` or `organization`: whether the action is scoped to an
 *   assigned site or to the whole organization.
 * - `grantable` — the catalogue may store this key on a custom role.
 * - `implemented` — an implemented route binds this action today
 *   (`authorization/implemented-actions.ts`).
 * - `activated` — this deployment activates the action for custom roles.
 * - `requires` — the other catalogue keys the operation needs at request time
 *   (`permission-metadata.ts`): `members.create` and `members.update` need
 *   `members.read`; `memberships.create` needs `memberships.read`,
 *   `members.read` and `plans.read`; `memberships.update` needs
 *   `memberships.read`.
 * - `limitation` — a truthful limit of the operation, or `null` when it has
 *   none. `memberships.update` carries the one that exists today: a custom
 *   role may change the recorded status only, and a plan or date correction
 *   is refused.
 *
 * `requires` and `limitation` are information for the editor. They never
 * select a grant for the Owner and never make a definition invalid: a role
 * that stores a write without its read is accepted, and the operation refuses
 * it.
 *
 * `activated` is only ever true for an implemented action, and it describes
 * that single action: one activated action never implies that the other stored
 * keys of a role are activated. The three states a caller can act on are
 * therefore distinct and truthful:
 *
 * | State | Stored on a new role? | Grants access? |
 * | --- | --- | --- |
 * | not grantable (Owner-locked) | no | no |
 * | grantable but not implemented | no — rejected on create | no |
 * | implemented but not activated | yes | no, until the action is activated |
 * | implemented and activated | yes | yes |
 */
export type StaffRolePermission = {
  key: string;
  label: string;
  group: string;
  boundary: PermissionBoundary;
  grantable: boolean;
  implemented: boolean;
  activated: boolean;
  /** The other catalogue keys the operation needs at request time. */
  requires: PermissionKey[];
  /** A truthful limit of the operation, or null when it has none. */
  limitation: string | null;
};

export type StaffRolePermissionCatalog = {
  catalogVersion: number;
  items: StaffRolePermission[];
  cashierPreset: { name: string; permissionKeys: readonly PermissionKey[] };
};
