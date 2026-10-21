import {
  permissionCatalog,
  type PermissionKey,
} from '../authorization/permission-catalog.js';

/**
 * Presentation metadata for the permission catalogue (GYM-82).
 *
 * The catalogue keys, their grantability and their boundary come from the
 * shared server catalogue (`permission-catalog.ts`); this file only adds the
 * human label and the group a checkbox is rendered under. It is deliberately
 * *not* a second registry: the key list is derived from the catalogue, so a
 * new catalogue key cannot appear here without a label.
 *
 * The labels describe the action, never a promise: "View members" is a
 * permission, not a statement that the action is currently reachable.
 */
export type PermissionGroupId =
  | 'members'
  | 'plans'
  | 'memberships'
  | 'billing';

export type PermissionMetadata = {
  label: string;
  group: PermissionGroupId;
};

export const permissionGroups: readonly {
  id: PermissionGroupId;
  label: string;
}[] = Object.freeze([
  { id: 'members', label: 'Members' },
  { id: 'plans', label: 'Membership plans' },
  { id: 'memberships', label: 'Memberships' },
  { id: 'billing', label: 'Billing' },
]);

const metadata: Readonly<Record<PermissionKey, PermissionMetadata>> =
  Object.freeze({
    'members.read': { label: 'View members', group: 'members' },
    'members.create': { label: 'Add members', group: 'members' },
    'members.update': { label: 'Edit members', group: 'members' },
    'plans.read': { label: 'View membership plans', group: 'plans' },
    // Owner-locked actions are never storable on a custom role. They are
    // listed so the catalogue is complete, not so they can be granted.
    'plans.create': { label: 'Create membership plans', group: 'plans' },
    'plans.update': { label: 'Edit membership plans', group: 'plans' },
    'memberships.read': { label: 'View memberships', group: 'memberships' },
    'memberships.create': { label: 'Add memberships', group: 'memberships' },
    'memberships.update': { label: 'Edit memberships', group: 'memberships' },
    'periods.read': { label: 'View billing periods', group: 'billing' },
    'periods.generate': { label: 'Generate billing periods', group: 'billing' },
    'payments.read': { label: 'View payments', group: 'billing' },
  });

export function permissionMetadataFor(key: PermissionKey): PermissionMetadata {
  return metadata[key];
}

/**
 * What an action needs before it can be exercised, and what it may not do.
 *
 * These are facts about the OPERATIONS the routes bind, read from the services
 * that declare them. They are not catalogue facts: the catalogue says which
 * keys exist, and the routes say what a request for one of them also needs.
 *
 *  - `members.create` and `members.update` also require `members.read`: the
 *    write echoes the affected row back through the Member read policy, so a
 *    write grant never implies a read grant
 *    (`apps/api/src/members/members-write.service.ts`).
 *  - `memberships.create` also requires `memberships.read`, plus the
 *    cross-resource `members.read` and `plans.read` the creation reads to
 *    resolve the Member and the Plan it names
 *    (`apps/api/src/memberships/memberships-write.service.ts`).
 *  - `memberships.update` also requires `memberships.read`. A custom role may
 *    change the recorded status only: a plan or date correction is refused,
 *    because the billing coverage behind the agreement is not readable for
 *    that role (the agreement guard in the same service).
 *  - The read keys, the Owner-locked Plan writes and the financial keys have no
 *    prerequisite. The financial keys bind no route yet, so they are reported
 *    as unavailable rather than as restricted.
 *
 * The prerequisites are INFORMATION. The role editor shows them next to the
 * checkbox, they never select a grant for the Owner, and a role that stores a
 * write without its read stays a valid definition: the API accepts it and the
 * operation refuses it, which is the reviewed write-without-read boundary.
 */
export type PermissionRequirement = {
  /** The other catalogue keys the operation needs at request time. */
  readonly requires: readonly PermissionKey[];
  /** A truthful limit of the operation, when it has one. */
  readonly limitation: string | null;
};

const requirements: Readonly<Record<PermissionKey, PermissionRequirement>> =
  Object.freeze({
    'members.read': { requires: [], limitation: null },
    'members.create': { requires: ['members.read'], limitation: null },
    'members.update': { requires: ['members.read'], limitation: null },
    'plans.read': { requires: [], limitation: null },
    'plans.create': { requires: [], limitation: null },
    'plans.update': { requires: [], limitation: null },
    'memberships.read': { requires: [], limitation: null },
    'memberships.create': {
      requires: ['memberships.read', 'members.read', 'plans.read'],
      limitation: null,
    },
    'memberships.update': {
      requires: ['memberships.read'],
      limitation:
        'Only the recorded status can be changed. A plan or a date correction is refused for a custom role, because the billing coverage behind the agreement is not readable for that role.',
    },
    'periods.read': { requires: [], limitation: null },
    'periods.generate': { requires: [], limitation: null },
    'payments.read': { requires: [], limitation: null },
  });

export function permissionRequirementFor(key: PermissionKey): PermissionRequirement {
  return requirements[key];
}

export function permissionGroupLabel(group: PermissionGroupId): string {
  return (
    permissionGroups.find((entry) => entry.id === group)?.label ?? 'Other'
  );
}

/** Catalogue order, so the catalogue is always presented the same way. */
export const permissionMetadataKeys = Object.freeze(
  Object.keys(permissionCatalog) as PermissionKey[],
);
