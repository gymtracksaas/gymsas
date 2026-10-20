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
 * Ownership: GYM-92 owns this file. Its consumer is the staff-role directory
 * (the Owner surface that lists and grants custom-role permissions), which
 * must be able to answer "can this key be exercised at all?".
 *
 * Coordination with the owner-role work (GYM-82): that branch carries its own
 * version of this file WITHOUT the membership keys. This GYM-92 copy is the
 * agreed superset, because GYM-92's migration lands first in the integration
 * order (GYM-92 then GYM-82). On integration the GYM-82 copy is DELETED in
 * favour of this one; do not keep both. The exported names are the same on
 * both sides on purpose, so the superseding file is a drop-in replacement.
 *
 * Dead on this branch by design: no production route imports this registry
 * yet, because the staff-role directory is GYM-82's deliverable. It is kept
 * here — not deleted — because deleting it would hand the integration a
 * smaller registry than the one this branch's routes already implement.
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
