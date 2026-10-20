import type { PermissionKey } from './permission-catalog.js';

/**
 * The catalogue keys that are actually bound to an implemented route.
 *
 * A catalogue key is not a route binding: `permissionCatalog` lists every
 * semantic action, including the ones no route enforces yet. This registry is
 * the single source of truth for the opposite question — which keys a custom
 * role can actually exercise — so role administration, the web capability
 * helpers and the acceptance suites never have to guess or keep a second list.
 *
 * Coordinate with the owner-role work (GYM-82): that branch carries its own
 * version of this file without the membership keys. At integration the
 * membership-aware version supersedes it; do not keep both. The exported names
 * are the same on both sides on purpose, so the superseding file is a drop-in
 * replacement.
 */
export const implementedActions: readonly PermissionKey[] = Object.freeze([
  'members.create',
  'members.read',
  'members.update',
  'memberships.create',
  'memberships.read',
  'memberships.update',
  'plans.read',
] as const);

/** Whether a catalogue key is bound to an implemented route. */
export function isImplementedAction(key: PermissionKey): boolean {
  return implementedActions.includes(key);
}
