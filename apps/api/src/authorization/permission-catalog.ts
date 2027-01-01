/**
 * Versioned action-permission catalogue (GYM-74 section 2, v1).
 *
 * Two invariants this file exists to keep:
 *  - Unknown actions deny. `isPermissionKey` is the only admission test, and the
 *    evaluator denies anything it does not recognise.
 *  - A catalogue key is not a route binding. A key may be declared here while no
 *    route enforces it yet; such a key denies every custom principal until the
 *    owning domain ticket (GYM-90–93) wires and tests it. Binding is expressed
 *    per route through `CustomerOperation.permission`, not by mere membership of
 *    this catalogue.
 *
 */
export const PERMISSION_CATALOG_VERSION = 1 as const;

export const permissionKeys = [
  'cash.handover.read',
  'members.read',
  'members.create',
  'members.update',
  'members.move',
  'members.archive',
  'plans.read',
  'plans.create',
  'plans.update',
  'memberships.read',
  'memberships.create',
  'memberships.update',
  'periods.read',
  'periods.generate',
  'payments.read',
  'payments.collect',
  'payments.price.change',
  'payments.summary.read',
  'receipts.find',
  'closures.manage',
  'schedule.read',
  'schedule.edit',
  'schedule.own.edit',
] as const;

export type PermissionKey = (typeof permissionKeys)[number];

/**
 * Whether the action is scoped to an assigned site, or applies to the whole
 * organisation. Membership plans are deliberately organisation-wide, matching
 * the existing RLS (`membership_plans_staff_*` has no site clause).
 */
export type PermissionBoundary = 'site' | 'organization';

export type PermissionDefinition = {
  /** May an Owner select this action on a custom role? */
  readonly grantable: boolean;
  readonly boundary: PermissionBoundary;
};

export const permissionCatalog: Readonly<
  Record<PermissionKey, PermissionDefinition>
> = Object.freeze({
  'cash.handover.read': { grantable: true, boundary: 'site' },
  'members.read': { grantable: true, boundary: 'site' },
  'members.create': { grantable: true, boundary: 'site' },
  'members.update': { grantable: true, boundary: 'site' },
  'members.move': { grantable: true, boundary: 'site' },
  'members.archive': { grantable: true, boundary: 'site' },
  'plans.read': { grantable: true, boundary: 'organization' },
  // Owner-only and preserved: checkbox role customisation is never authority to
  // change prices (GYM-74 section 3). Not grantable, so not storable.
  'plans.create': { grantable: false, boundary: 'organization' },
  'plans.update': { grantable: false, boundary: 'organization' },
  'memberships.read': { grantable: true, boundary: 'site' },
  'memberships.create': { grantable: true, boundary: 'site' },
  'memberships.update': { grantable: true, boundary: 'site' },
  'periods.read': { grantable: true, boundary: 'site' },
  'periods.generate': { grantable: true, boundary: 'site' },
  'payments.read': { grantable: true, boundary: 'site' },
  'payments.collect': { grantable: true, boundary: 'site' },
  'payments.price.change': { grantable: true, boundary: 'site' },
  'payments.summary.read': { grantable: true, boundary: 'site' },
  'receipts.find': { grantable: true, boundary: 'site' },
  'closures.manage': { grantable: true, boundary: 'site' },
  'schedule.read': { grantable: true, boundary: 'site' },
  'schedule.edit': { grantable: true, boundary: 'site' },
  'schedule.own.edit': { grantable: true, boundary: 'site' },
});

export const grantablePermissionKeys: readonly PermissionKey[] = Object.freeze(
  permissionKeys.filter((key) => permissionCatalog[key].grantable),
);

export function isPermissionKey(value: unknown): value is PermissionKey {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(permissionCatalog, value)
  );
}

export function isGrantablePermissionKey(value: unknown): value is PermissionKey {
  return isPermissionKey(value) && permissionCatalog[value].grantable;
}

/**
 * Which action keys a route for a given customer resource may declare.
 *
 * This is a defence-in-depth invariant, not the binding itself: the binding is
 * the route declaring a key (see `CustomerOperation.permission`). It stops a
 * mis-declared route from reaching a custom role with a permission that belongs
 * to a different domain, and it is what makes `staff` (and therefore all staff
 * and role administration) structurally ungrantable.
 *
 * Financial routes share the existing `memberships` resource scope:
 * `FinancialReadService`/`FinancialWriteService` call `withCustomerRead` /
 * `withCustomerWrite` with `resource: 'memberships'`, so `periods.*` and
 * `payments.read` are declared against it.
 */
export const resourcePermissions: Readonly<
  Record<string, readonly PermissionKey[]>
> = Object.freeze({
  schedule: unmodifiable(['schedule.read', 'schedule.edit', 'schedule.own.edit']),
  members: unmodifiable([
    'members.read',
    'members.create',
    'members.update',
    'members.move',
    'members.archive',
  ]),
  'membership-plans': unmodifiable([
    'plans.read',
    'plans.create',
    'plans.update',
  ]),
  memberships: unmodifiable([
    'cash.handover.read',
    'memberships.read',
    'memberships.create',
    'memberships.update',
    'periods.read',
    'periods.generate',
    'payments.read',
    'payments.collect',
    'payments.price.change',
    'receipts.find',
  ]),
  'payments-summary': unmodifiable(['payments.summary.read']),
  closures: unmodifiable(['closures.manage']),
  // Protected: Owner staff/role administration is never a custom-role action.
  staff: unmodifiable([]),
});

function unmodifiable(values: readonly PermissionKey[]): readonly PermissionKey[] {
  return Object.freeze([...values]);
}

export function isPermissionAllowedForResource(
  resource: string,
  key: PermissionKey,
): boolean {
  return (resourcePermissions[resource] ?? []).includes(key);
}
