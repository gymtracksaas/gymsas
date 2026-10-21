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
 * Coordination with the owner-role work (GYM-82): that branch carried its own
 * version of this file WITHOUT the membership keys. This copy is the agreed
 * superset, because GYM-92's migration lands first in the integration order
 * (GYM-92 then GYM-82), and on integration the GYM-82 copy is DELETED in
 * favour of this one. The exported names are the same on both sides on
 * purpose, so the superseding file is a drop-in replacement.
 *
 * Its consumer is the staff-role directory (GYM-82): the Owner surface that
 * lists and grants custom-role permissions, which must be able to answer "can
 * this key be exercised at all?". With the Membership operations now bound
 * (GYM-92), the membership keys are in this registry too.
 *
 * GYM-93 adds the three financial bindings: `periods.read`,
 * `periods.generate` and `payments.read`. They are listed here because the
 * financial routes now declare them and the matching RLS branches ship in
 * `supabase/migrations/20261019220000_financial_permissions.sql`, so a role
 * that stores one of them exercises a real route. The key stays listed while
 * the deployment rollout for it is disabled: a stored grant is not an
 * activated capability, and the registry answers "is this key bound to a
 * route", not "is it switched on".
 */
export const implementedActions: readonly PermissionKey[] = Object.freeze([
  'members.create',
  'members.read',
  'members.update',
  'memberships.create',
  'memberships.read',
  'memberships.update',
  'payments.read',
  'periods.generate',
  'periods.read',
  'plans.read',
] as const);

/** Whether a catalogue key is bound to an implemented route. */
export function isImplementedAction(key: PermissionKey): boolean {
  return implementedActions.includes(key);
}
