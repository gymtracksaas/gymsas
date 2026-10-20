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

export function permissionGroupLabel(group: PermissionGroupId): string {
  return (
    permissionGroups.find((entry) => entry.id === group)?.label ?? 'Other'
  );
}

/** Catalogue order, so the catalogue is always presented the same way. */
export const permissionMetadataKeys = Object.freeze(
  Object.keys(permissionCatalog) as PermissionKey[],
);
