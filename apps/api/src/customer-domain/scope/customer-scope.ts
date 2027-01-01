import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { membershipAnnouncementSummary } from '../../announcements/announcement-summary.js';
import type { AuthenticatedUser } from '../../auth/auth-user.js';
import {
  isPermissionAllowedForResource,
  isPermissionKey,
  permissionCatalog,
  type PermissionKey,
} from '../../authorization/permission-catalog.js';
import { RbacRolloutState } from '../../authorization/rbac-rollout.js';
import { CredentialGateReadException, CredentialGateService } from '../../auth/credential-gate.service.js';
import type {
  DatabaseService,
  DatabaseTransaction,
  IdentityReadBudget,
} from '../../database/database.service.js';
import {
  organizations,
  siteAssignments,
  staffMemberships,
  staffRolePermissions,
  staffRoles,
} from '../../database/schema/index.js';
import { runObservedDatabaseTransaction } from '../../telemetry/telemetry.database.js';
import type { ContextSite } from '../../me/me-context.types.js';
import { ownPhotoVersion, visibleMembershipCount } from '../../me/me.service.js';
import {
  activeWorkspaceCapture,
  noteSelectedWorkspace,
  noteSelectedWorkspaceLoaded,
  selectedWorkspaceFromRow,
  type SelectedWorkspace,
} from '../../me/selected-workspace.js';
import { platformAdminEligibility } from '../../platform-admin/platform-admin.service.js';
import { skippedSetupSteps, type OptionalSetupStep } from '../../setup-checklist/optional-steps.js';
import { acquireOrganizationMutex } from '../../admin-provisioning/organization-write-lock.js';
import { statementTimeoutConfigSql } from '../../database/read-budget.js';
import { CustomerDomainError } from '../errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../errors/database-errors.js';
import { organizationHeader, uuid } from '../validation/scalars.js';

export type CustomerResource =
  | 'members'
  | 'announcements'
  | 'membership-plans'
  | 'memberships'
  // Owner staff administration (GYM-85) shares this live-membership scope
  // resolution and the organization mutex, but is Owner-only for reads and
  // writes alike. It is not a customer resource; the staff module owns its
  // persistence, and it is never custom-role grantable.
  | 'staff'
  | 'sites'
  | 'membership-deadlines'
  | 'payments-summary'
  | 'closures'
  | 'schedule';

/**
 * Effective access for one verified identity in one organization.
 *
 * `role` is the discriminator. `'owner'` and `'manager'` preserve the exact
 * legacy behaviour; `'custom'` is governed only by `permissions` (the granted
 * catalogue keys) and never by the role's name. `permissions` is empty unless
 * `role === 'custom'`.
 */
export type CustomerScope = {
  organizationId: string;
  authUserId?: string;
  role: 'owner' | 'manager' | 'custom';
  siteIds: readonly string[];
  organizationStatus: 'active' | 'suspended' | 'provisioning';
  permissions: ReadonlySet<PermissionKey>;
  membershipId?: string;
};

const NO_PERMISSIONS: ReadonlySet<PermissionKey> = new Set<PermissionKey>();

/**
 * Resolve live access inside an already-opened, restricted-runtime transaction.
 *
 * Never trusts a request value: the organization is bound to the verified
 * `authUserId` through the live staff membership row. A membership with no
 * recognised role, a revoked membership, or a missing organization is denied.
 */
export async function resolveScope(
  tx: DatabaseTransaction,
  authUserId: string,
  organizationId: string,
): Promise<CustomerScope> {
  const capture = activeWorkspaceCapture(authUserId);
  if (capture) {
    const { scope, workspace } = await resolveScopeWithWorkspace(
      tx,
      capture.user,
      organizationId,
      capture.rollout,
    );
    noteSelectedWorkspaceLoaded(tx, authUserId, organizationId, workspace);
    return scope;
  }
  const [membership] = await runObservedDatabaseTransaction('customer_scope', async () => tx
    .select(scopeColumns)
    .from(staffMemberships)
    .innerJoin(organizations, eq(organizations.id, staffMemberships.organizationId))
    .where(liveMembership(authUserId, organizationId)));
  const scope = scopeFromMembership(membership, organizationId, authUserId);
  noteSelectedWorkspace(tx, authUserId, organizationId);
  return scope;
}

type SelectedScopeWorkspaceRow = {
  membershipId?: string;
  role: string | null;
  customRoleId: string | null;
  organizationId: string;
  organizationName: string;
  logoVersion?: string | null;
  organizationStatus: CustomerScope['organizationStatus'];
  customRoleName: string | null;
  permissionKeys: string[];
  assignedSites: ContextSite[] | null;
  ownerSites: ContextSite[] | null;
  cashPinRequired: boolean | null;
  hasCashPin: boolean;
  announcementSummary: unknown;
  platformAdmin: boolean;
  photoVersion?: string | null;
  organizationCount: number;
  sectionTimeoutSet?: boolean;
  setupChecklistVisible?: boolean;
  setupChecklistSkippedStaff?: boolean;
  setupChecklistSkippedOffers?: boolean;
  setupChecklistSkippedInsurance?: boolean;
  setupChecklistSkippedFees?: boolean;
  setupChecklistSkippedSchedule?: boolean;
  scheduleToday?: unknown;
};

export async function resolveScopeWithWorkspace(
  tx: DatabaseTransaction,
  user: AuthenticatedUser,
  organizationId: string,
  rollout: RbacRolloutState,
  sectionTimeoutMs?: number,
): Promise<{
  scope: CustomerScope;
  workspace: SelectedWorkspace | null;
  sectionTimeoutSet?: boolean;
  setupChecklist?: { visible: boolean; skippedSteps: OptionalSetupStep[] };
  scheduleToday?: unknown;
}> {
  const [row] = await runObservedDatabaseTransaction('customer_workspace', async () => tx.execute<SelectedScopeWorkspaceRow>(sql`
    SELECT
      m.id AS "membershipId",
      m.role AS role,
      m.custom_role_id AS "customRoleId",
      o.id AS "organizationId",
      o.name AS "organizationName",
      o.logo_version AS "logoVersion",
      o.status AS "organizationStatus",
      r.name AS "customRoleName",
      to_jsonb(CASE WHEN r.id IS NULL THEN ARRAY[]::text[]
        ELSE ARRAY(
          SELECT p.permission_key::text
          FROM app.staff_role_permissions AS p
          WHERE p.staff_role_id = r.id
        ) END) AS "permissionKeys",
      CASE WHEN m.role = 'owner' THEN NULL
        ELSE (
          SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'timezone', s.timezone) ORDER BY s.name)
          FROM app.site_assignments AS a
          JOIN app.sites AS s ON s.organization_id = a.organization_id AND s.id = a.site_id
          WHERE a.organization_id = m.organization_id
            AND a.staff_membership_id = m.id
            AND a.revoked_at IS NULL
        ) END AS "assignedSites",
      CASE WHEN m.role = 'owner' AND o.status <> 'provisioning' THEN COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'timezone', s.timezone) ORDER BY s.name)
          FROM app.sites AS s
          WHERE s.organization_id = o.id
        ), '[]'::jsonb)
        ELSE NULL END AS "ownerSites",
      COALESCE(cs.cash_pin_required, false) AS "cashPinRequired",
      EXISTS (
        SELECT 1 FROM private.staff_cash_pins AS pin
        WHERE pin.organization_id = o.id AND pin.auth_user_id = ${user.id}
      ) AS "hasCashPin",
      ${membershipAnnouncementSummary()} AS "announcementSummary",
      ${platformAdminEligibility(user.id)} AS "platformAdmin",
      ${ownPhotoVersion(user.id)} AS "photoVersion",
      ${visibleMembershipCount(user.id, rollout)} AS "organizationCount"
      ${sectionTimeoutMs === undefined
        ? sql``
        : sql`, (CASE WHEN m.role IS NOT NULL THEN ${statementTimeoutConfigSql(sectionTimeoutMs)} END) IS NOT NULL AS "sectionTimeoutSet",
      (CASE WHEN m.role = 'owner' THEN (c.organization_id IS NULL OR NOT c.hidden) ELSE false END) AS "setupChecklistVisible",
      (CASE WHEN m.role = 'owner' THEN COALESCE(c.skipped_staff, false) ELSE false END) AS "setupChecklistSkippedStaff",
      (CASE WHEN m.role = 'owner' THEN COALESCE(c.skipped_offers, false) ELSE false END) AS "setupChecklistSkippedOffers",
      (CASE WHEN m.role = 'owner' THEN COALESCE(c.skipped_insurance, false) ELSE false END) AS "setupChecklistSkippedInsurance",
      (CASE WHEN m.role = 'owner' THEN COALESCE(c.skipped_fees, false) ELSE false END) AS "setupChecklistSkippedFees",
      (CASE WHEN m.role = 'owner' THEN COALESCE(c.skipped_schedule,false) ELSE false END) AS "setupChecklistSkippedSchedule",
      CASE WHEN o.status='active' AND EXISTS(SELECT 1 FROM app.organization_schedule_settings setting WHERE setting.organization_id=o.id AND setting.enabled)
      THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',shift.id,'siteName',site.name,'staffName',CASE WHEN shift.staff_name='Personnel' THEN shift.staff_name||' · '||right(shift.staff_membership_id::text,6) ELSE shift.staff_name END,'needsReplacement',NOT EXISTS(SELECT 1 FROM app.staff_memberships planned WHERE planned.organization_id=shift.organization_id AND planned.id=shift.staff_membership_id AND planned.revoked_at IS NULL AND (planned.role='owner' OR EXISTS(SELECT 1 FROM app.site_assignments assignment WHERE assignment.organization_id=planned.organization_id AND assignment.staff_membership_id=planned.id AND assignment.site_id=shift.site_id AND assignment.revoked_at IS NULL))),'day',day.d::date::text,'start',to_char(COALESCE(exc.start_time,shift.start_time)::interval,'HH24:MI'),'end',to_char(COALESCE(exc.end_time,shift.end_time)::interval,'HH24:MI')) ORDER BY day.d,COALESCE(exc.start_time,shift.start_time),site.name,shift.id),'[]'::jsonb)
        FROM app.staff_schedule_shifts shift JOIN app.sites site ON site.organization_id=shift.organization_id AND site.id=shift.site_id
        CROSS JOIN LATERAL generate_series((statement_timestamp() AT TIME ZONE site.timezone)::date::timestamp,
          ((statement_timestamp() AT TIME ZONE site.timezone)::date+CASE WHEN m.role='owner' THEN 0 ELSE 6 END)::timestamp,'1 day') day(d)
        LEFT JOIN app.staff_schedule_exceptions exc ON exc.organization_id=shift.organization_id AND exc.series_id=shift.series_id AND exc.day=day.d::date
        WHERE shift.organization_id=o.id AND (m.role='owner' OR shift.staff_membership_id=m.id)
          AND shift.first_day<=(statement_timestamp() AT TIME ZONE 'UTC')::date+8
          AND (shift.last_day IS NULL OR shift.last_day>=(statement_timestamp() AT TIME ZONE 'UTC')::date-1)
          AND day.d::date>=shift.first_day
          AND (shift.last_day IS NULL OR day.d::date<=shift.last_day) AND (day.d::date-shift.first_day)%7=0 AND NOT COALESCE(exc.cancelled,false))
      ELSE NULL END AS "scheduleToday"`
      }
    FROM app.staff_memberships AS m
    JOIN app.organizations AS o ON o.id = m.organization_id
    LEFT JOIN app.staff_roles AS r ON r.id = m.custom_role_id
      AND r.organization_id = m.organization_id
    LEFT JOIN app.organization_cash_settings AS cs ON cs.organization_id = o.id
    ${sectionTimeoutMs === undefined
      ? sql``
      : sql`LEFT JOIN app.organization_setup_checklists AS c ON c.organization_id = o.id`}
    WHERE m.organization_id = ${organizationId}
      AND m.auth_user_id = ${user.id}
      AND m.revoked_at IS NULL
  `));
  const assignedSites = row?.assignedSites ?? [];
  const scope = scopeFromMembership(row ? {
    ...(row.membershipId ? { membershipId: row.membershipId } : {}),
    siteIds: row.role === 'owner' ? [] : assignedSites.map((site) => site.id),
    permissionKeys: row.permissionKeys,
    role: row.role,
    customRoleId: row.customRoleId,
    organizationStatus: row.organizationStatus,
  } : undefined, organizationId, user.id);
  if (!row) return { scope, workspace: null };
  const displaySites = row.role === 'owner'
    ? row.organizationStatus === 'provisioning' ? [] : row.ownerSites ?? []
    : row.organizationStatus === 'active' && (
      row.role === 'manager' || (
        (row.role === null || (row.role !== 'owner' && row.role !== 'manager'))
        && row.customRoleName !== null
        && rollout.customRolesEnabled
      )
    ) ? assignedSites : [];
  const workspace = selectedWorkspaceFromRow({
    platformAdmin: row.platformAdmin === true,
    photoVersion: row.photoVersion ?? null,
    organizationCount: Number(row.organizationCount) || 0,
    memberships: [{
      id: row.organizationId,
      name: row.organizationName,
      logoVersion: row.logoVersion ?? null,
      status: row.organizationStatus,
      role: row.role,
      customRoleId: row.customRoleId,
      customRoleName: row.customRoleName,
      permissions: row.permissionKeys,
      sites: displaySites,
      cashPinRequired: row.cashPinRequired === true,
      hasCashPin: row.hasCashPin === true,
      announcementSummary: row.announcementSummary,
    }],
  }, user, organizationId, rollout);
  if (sectionTimeoutMs === undefined) return { scope, workspace };
  return {
    scope,
    workspace,
    sectionTimeoutSet: row.sectionTimeoutSet === true,
    scheduleToday: row.scheduleToday,
    setupChecklist: {
      visible: row.setupChecklistVisible === true,
      skippedSteps: skippedSetupSteps({
        skippedStaff: row.setupChecklistSkippedStaff, skippedOffers: row.setupChecklistSkippedOffers, skippedInsurance: row.setupChecklistSkippedInsurance, skippedFees: row.setupChecklistSkippedFees, skippedSchedule: row.setupChecklistSkippedSchedule,
      }),
    },
  };
}

const scopeColumns = {
  membershipId: staffMemberships.id,
  siteIds: sql<string[]>`to_jsonb(CASE WHEN ${staffMemberships.role} = 'owner' THEN ARRAY[]::uuid[]
    ELSE ARRAY(SELECT ${siteAssignments.siteId} FROM ${siteAssignments}
      WHERE ${siteAssignments.organizationId} = ${staffMemberships.organizationId}
        AND ${siteAssignments.staffMembershipId} = ${staffMemberships.id}
        AND ${siteAssignments.revokedAt} IS NULL) END)`,
  permissionKeys: sql<string[]>`to_jsonb(CASE WHEN ${staffMemberships.customRoleId} IS NULL THEN ARRAY[]::text[]
    ELSE ARRAY(SELECT ${staffRolePermissions.permissionKey}::text FROM ${staffRolePermissions}
      JOIN ${staffRoles} ON ${staffRoles.id} = ${staffRolePermissions.staffRoleId}
      WHERE ${staffRoles.organizationId} = ${staffMemberships.organizationId}
        AND ${staffRoles.id} = ${staffMemberships.customRoleId}) END)`,
  role: staffMemberships.role,
  customRoleId: staffMemberships.customRoleId,
  organizationStatus: organizations.status,
};

type ScopeMembership = {
  membershipId?: string;
  siteIds: string[];
  permissionKeys: string[];
  role: string | null;
  customRoleId: string | null;
  organizationStatus: CustomerScope['organizationStatus'];
};

function liveMembership(authUserId: string, organizationId: string): SQL | undefined {
  return and(
    eq(staffMemberships.organizationId, organizationId),
    eq(staffMemberships.authUserId, authUserId),
    isNull(staffMemberships.revokedAt),
  );
}

function scopeFromMembership(membership: ScopeMembership | undefined, organizationId: string, authUserId?: string): CustomerScope {
  if (!membership) throw new CustomerDomainError('FORBIDDEN', 'organization_denied');

  let role: CustomerScope['role'];
  let permissions: ReadonlySet<PermissionKey> = NO_PERMISSIONS;

  if (membership.customRoleId !== null) {
    // A custom role governs this membership. Carrying a legacy role as well is
    // contradictory (database CHECK); treat it as corrupt and deny rather than
    // guess which representation is real.
    if (membership.role !== null) throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
    role = 'custom';
    permissions = grantablePermissions(membership.permissionKeys);
  } else if (membership.role === 'owner' || membership.role === 'manager') {
    role = membership.role;
  } else {
    // Absent or unrecognised legacy role with no custom role: default deny.
    throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  }

  return {
    organizationId,
    ...(authUserId ? { authUserId } : {}),
    role,
    permissions,
    organizationStatus: membership.organizationStatus,
    siteIds: role === 'owner' ? [] : membership.siteIds,
    ...(membership.membershipId === undefined ? {} : { membershipId: membership.membershipId }),
  };
}

/**
 * Granted keys for one custom role, bounded to the organization and filtered
 * through the catalogue. Stored keys the catalogue does not recognise as
 * grantable (a future/hand-written row) are dropped, never honoured.
 */
function grantablePermissions(keys: string[]): ReadonlySet<PermissionKey> {
  const granted = new Set<PermissionKey>();
  for (const key of keys) {
    if (isPermissionKey(key) && permissionCatalog[key].grantable) granted.add(key);
  }
  return granted;
}

/** The explicit action being attempted, as declared by its route. */
export type CustomerPermissionRequest = {
  resource: CustomerResource;
  /**
   * The exact catalogue action. Optional: a route that does not declare one can
   * never be reached by a custom role, which keeps unmigrated sibling routes
   * fail-closed until their domain ticket wires them (GYM-90–93).
   */
  permission?: PermissionKey;
  siteId?: string;
};

export function assertActiveOrganization(
  scope: Pick<CustomerScope, 'organizationStatus'>,
): void {
  if (scope.organizationStatus !== 'active') {
    throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
  }
}

export function assertCustomerPermission(
  scope: CustomerScope,
  request: CustomerPermissionRequest,
  write: boolean,
  rollout: RbacRolloutState = RbacRolloutState.disabled(),
): void {
  if (scope.role === 'custom') {
    assertCustomRolePermission(scope, request, write, rollout);
    return;
  }

  // --- Legacy Owner / Manager behaviour, preserved exactly. ---
  if (
    (request.resource === 'staff' || request.resource === 'sites' || request.resource === 'membership-deadlines' || request.resource === 'payments-summary' || request.resource === 'closures') &&
    scope.role !== 'owner'
  )
    throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  if (request.permission === 'payments.price.change' && scope.role !== 'owner')
    throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  if (write && request.resource === 'membership-plans' && scope.role !== 'owner')
    throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  if (write) assertActiveOrganization(scope);
  if (
    request.resource !== 'membership-plans' &&
    request.siteId !== undefined &&
    scope.role === 'manager' &&
    !scope.siteIds.includes(request.siteId)
  )
    throw new CustomerDomainError('FORBIDDEN', 'site_denied');
}

/**
 * Whether an action is effective for this scope right now.
 *
 * The non-throwing counterpart of `assertCustomerPermission`, for a permission
 * that is OPTIONAL for the route: a nullable relation projection must be
 * nulled for a role that may not read it, not refuse the whole request.
 *
 * It answers exactly the question `assertCustomerPermission` answers, so an
 * optional gate and a mandatory gate can never disagree. A custom role needs
 * the action granted on its role AND activated in this deployment: a stored
 * grant the rollout has not activated is not effective, and the deployment
 * default (nothing activated) makes every custom action ineffective. Legacy
 * Owner and Manager staff never consult the catalogue, so an action is
 * effective for them exactly as the legacy behaviour always was.
 */
export function isCustomerPermissionEffective(
  scope: CustomerScope,
  request: CustomerPermissionRequest,
  rollout: RbacRolloutState = RbacRolloutState.disabled(),
): boolean {
  try {
    assertCustomerPermission(scope, request, false, rollout);
    return true;
  } catch (error) {
    if (error instanceof CustomerDomainError) return false;
    throw error;
  }
}

function isTeamAnnouncementRead(request: CustomerPermissionRequest, write: boolean): boolean {
  return !write && request.resource === 'announcements' && request.permission === undefined;
}

/**
 * Custom-role decision. Every failure is a denial; there is no permissive path.
 *
 * Order matters for clarity, not for safety: each check denies on its own.
 */
function assertCustomRolePermission(
  scope: CustomerScope,
  request: CustomerPermissionRequest,
  write: boolean,
  rollout: RbacRolloutState,
): void {
  if (rollout.customRolesEnabled && isTeamAnnouncementRead(request, write)) return;
  const permission = request.permission;
  // Unknown or undeclared action: the route has not been migrated, so a custom
  // role can never reach it.
  if (permission === undefined || !isPermissionKey(permission))
    throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  // The declared action must belong to this resource. This is what makes staff
  // administration structurally ungrantable.
  if (!isPermissionAllowedForResource(request.resource, permission))
    throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  const definition = permissionCatalog[permission];
  // Protected Owner/system action: never grantable, never storable.
  if (!definition.grantable) throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  // Disabled rollout state: custom-role enforcement is not active for this
  // action in this deployment.
  if (!rollout.isActionEnabled(permission))
    throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  // Missing grant on the role.
  if (!scope.permissions.has(permission))
    throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  // Organization lifecycle, same rule as legacy writes.
  if (write) assertActiveOrganization(scope);
  // Site boundary: a site-scoped action must name one of the assigned sites.
  // No site named means "all assigned sites", which the query predicate already
  // restricts (zero sites yields zero rows).
  if (
    definition.boundary === 'site' &&
    request.siteId !== undefined &&
    !scope.siteIds.includes(request.siteId)
  )
    throw new CustomerDomainError('FORBIDDEN', 'site_denied');
}

/**
 * A co-grant on another resource.
 *
 * `alsoRequire` on a `CustomerOperation` is a same-resource co-grant: its key
 * is checked against the operation's own resource. A co-grant that belongs to a
 * different resource (a Membership write that must read a Member or a Plan)
 * cannot be expressed that way, and loosening the resource check would let a
 * route claim a permission it does not own. A co-grant therefore names the
 * resource that owns its permission.
 */
export type CustomerPermissionCoGrant = {
  /** The resource whose catalogue namespace owns `permission`. */
  resource: CustomerResource;
  /** The exact catalogue action required on that resource. */
  permission: PermissionKey;
};

/**
 * Assert one cross-resource co-grant against the live scope.
 *
 * The co-grant is resolved as a READ on its own resource: it authorizes
 * reading that resource's rows for this operation, never writing them. Legacy
 * Owner/Manager staff are unaffected — the legacy branch of
 * `assertCustomerPermission` ignores catalogue keys — so a route can call this
 * unconditionally without changing legacy behaviour.
 *
 * A route uses this when the co-grant is conditional (it depends on the
 * request payload, e.g. a Membership update that only reads a Plan when the
 * plan changes). Unconditional co-grants belong on the operation as
 * `alsoRequireAcross` and are asserted by the wrappers.
 */
export function assertCustomerCoGrant(
  scope: CustomerScope,
  coGrant: CustomerPermissionCoGrant,
  rollout: RbacRolloutState = RbacRolloutState.disabled(),
): void {
  assertCustomerPermission(
    scope,
    { resource: coGrant.resource, permission: coGrant.permission },
    false,
    rollout,
  );
}

/**
 * Assert every cross-resource co-grant an operation declares.
 *
 * Same live scope, same transaction, read semantics: a co-grant never implies
 * a write on the other resource.
 */
function assertCrossResourceCoGrants(
  scope: CustomerScope,
  operation: CustomerOperation,
  rollout: RbacRolloutState,
): void {
  const coGrants = typeof operation.alsoRequireAcross === 'function'
    ? operation.alsoRequireAcross()
    : operation.alsoRequireAcross;
  for (const coGrant of coGrants ?? []) {
    assertCustomerCoGrant(scope, coGrant, rollout);
  }
}

export function customerPredicate(
  scope: CustomerScope,
  columns: { organizationId: PgColumn; siteId?: PgColumn },
): SQL {
  const organization = eq(columns.organizationId, scope.organizationId);
  if (columns.siteId === undefined || scope.role === 'owner')
    return organization;
  const sites = scope.siteIds.length === 0
    ? sql`false`
    : inArray(columns.siteId, [...scope.siteIds]);
  return sql`(${organization} and ${sites})`;
}

/**
 * A co-grant on another resource.
 *
 * `alsoRequire` on a `CustomerOperation` is a same-resource co-grant: its key
 * is checked against the operation's own resource. A co-grant that belongs to a
 * different resource (a Membership write that must read a Member or a Plan)
 * cannot be expressed that way, and loosening the resource check would let a
 * route claim a permission it does not own. A co-grant therefore names the
 * resource that owns its permission.
 */
export function deferredInput<T>(parse: () => T): {
  validate: () => void;
  value: () => T;
} {
  let parsed = false;
  let result: T;
  return {
    validate() {
      if (parsed) return;
      result = parse();
      parsed = true;
    },
    value() {
      if (!parsed) throw new Error('Input accessed before credential validation');
      return result;
    },
  };
}

export type CustomerOperation = {
  organizationHeader: unknown;
  resource: CustomerResource;
  siteId?: unknown;
  resolveSiteId?: () => unknown;
  /**
   * The exact catalogue action this route enforces. Only a route that declares
   * one can ever be reached by a custom role; omitting it denies custom roles.
   */
  permission?: PermissionKey;
  /**
   * An additional catalogue action required alongside `permission` for the
   * same resource. GYM-90 declares `members.read` here: the contracted
   * POST/PATCH echo reads the affected row back through the SELECT policy,
   * which stays keyed on `members.read` only (a write grant never implies
   * general read). GYM-93 declares `periods.read` for the payment reads,
   * whose query reads the membership periods it reports on, and for the
   * period generation, whose contracted response is the created period.
   * Missing either grant denies with FORBIDDEN. Legacy Owner/Manager staff
   * are unaffected: the legacy branch below ignores catalogue keys.
   */
  alsoRequire?: PermissionKey;
  /**
   * Cross-resource co-grants: additional catalogue actions required alongside
   * `permission`, each bound to the resource that owns it.
   *
   * A route needs this when it reads another resource's rows to do its own
   * work — a Membership write reads the Member and the Plan it references.
   * The co-grant is resolved in the same transaction, against the same live
   * scope, and as a READ: it grants no write on the other resource and never
   * implies one. Missing either grant denies with FORBIDDEN before any write.
   * Legacy Owner/Manager staff are unaffected: the legacy branch ignores
   * catalogue keys.
   *
   * Unlike the same-resource `alsoRequire`, which names the action this
   * operation needs on its own resource, a cross-resource co-grant applies to
   * reads and writes alike: it always authorizes reading the other resource's
   * rows for this operation.
   */
  alsoRequireAcross?:
    | readonly CustomerPermissionCoGrant[]
    | (() => readonly CustomerPermissionCoGrant[]);
  /**
   * Custom-role rollout gate. Omitting it is the disabled state, so a route
   * that does not opt in denies every custom principal.
   */
  rbacRollout?: RbacRolloutState;
};
function operationIdentity(
  user: AuthenticatedUser | undefined,
  operation: CustomerOperation,
) {
  if (!user) throw new CustomerDomainError('UNAUTHENTICATED');
  const rawSiteId = operation.resolveSiteId ? operation.resolveSiteId() : operation.siteId;
  return {
    user,
    authUserId: uuid(user.id),
    organizationId: organizationHeader(operation.organizationHeader),
    siteId: rawSiteId === undefined ? undefined : uuid(rawSiteId),
  };
}

function permissionRequest(
  operation: CustomerOperation,
  siteId: string | undefined,
): CustomerPermissionRequest {
  return {
    resource: operation.resource,
    ...(operation.permission === undefined
      ? {}
      : { permission: operation.permission }),
    ...(siteId === undefined ? {} : { siteId }),
  };
}

// Identity comes only from SupabaseJwtGuard + CurrentUser, never from a request body.
export async function withCustomerRead<T>(
  database: DatabaseService,
  user: AuthenticatedUser | undefined,
  operation: CustomerOperation,
  work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
  validate?: () => void,
  budget?: IdentityReadBudget,
): Promise<T> {
  if (!user) throw new CustomerDomainError('UNAUTHENTICATED');
  return new CredentialGateService(database).withAllowedIdentityRead(
    user,
    async (tx) => {
      validate?.();
      return readAuthorizedScope(tx, operationIdentity(user, operation), operation, work);
    },
    budget,
  ).catch(maskGateDenial);
}

function maskGateDenial(error: unknown): never {
  throw error instanceof CredentialGateReadException ? translateCustomerDatabaseError(error) : error;
}

export async function readCustomerScope<T>(
  tx: DatabaseTransaction,
  user: AuthenticatedUser | undefined,
  operation: CustomerOperation,
  work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
): Promise<T> {
  return readAuthorizedScope(tx, operationIdentity(user, operation), operation, work);
}

async function readAuthorizedScope<T>(
  tx: DatabaseTransaction,
  identity: ReturnType<typeof operationIdentity>,
  operation: CustomerOperation,
  work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
): Promise<T> {
  const rollout = operation.rbacRollout ?? RbacRolloutState.disabled();
  const scope = await resolveScope(
    tx,
    identity.authUserId,
    identity.organizationId,
  );
  assertCustomerPermission(
    scope,
    permissionRequest(operation, identity.siteId),
    false,
    rollout,
  );
  if (operation.alsoRequire !== undefined) {
    assertCustomerPermission(
      scope,
      {
        resource: operation.resource,
        permission: operation.alsoRequire,
        ...(identity.siteId === undefined ? {} : { siteId: identity.siteId }),
      },
      false,
      rollout,
    );
  }
  assertCrossResourceCoGrants(scope, operation, rollout);
  return work(tx, scope);
}

export async function withCustomerWrite<T>(
  database: DatabaseService,
  user: AuthenticatedUser | undefined,
  operation: CustomerOperation,
  work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
  validate?: () => void,
): Promise<T> {
  if (!user) throw new CustomerDomainError('UNAUTHENTICATED');
  const rollout = operation.rbacRollout ?? RbacRolloutState.disabled();
  return new CredentialGateService(database).withAllowedIdentityWrite(user, async (tx) => {
    validate?.();
    const identity = operationIdentity(user, operation);
    await acquireOrganizationMutex(tx, identity.organizationId);
    const scope = await resolveScope(
      tx,
      identity.authUserId,
      identity.organizationId,
    );
    assertCustomerPermission(
      scope,
      permissionRequest(operation, identity.siteId),
      true,
      rollout,
    );
    // Co-required grant (GYM-90 write-without-read boundary): resolved in the
    // same transaction, against the same live scope, as a read so lifecycle
    // applies but no write is implied.
    if (operation.alsoRequire !== undefined) {
      assertCustomerPermission(
        scope,
        {
          resource: operation.resource,
          permission: operation.alsoRequire,
          ...(identity.siteId === undefined ? {} : { siteId: identity.siteId }),
        },
        false,
        rollout,
      );
    }
    // Cross-resource co-grants (GYM-92): a Membership write reads the Member
    // and the Plan it references, so those reads need their own grants on
    // their own resources. Denied before any write work runs.
    assertCrossResourceCoGrants(scope, operation, rollout);
    return work(tx, scope);
  }).catch(maskGateDenial);
}
