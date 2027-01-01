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
 * Ownership: the RBAC foundation in `apps/api/src/authorization` owns this
 * registry, next to `permission-catalog.ts`, which stays authoritative for
 * the semantic meaning of every key. A key belongs here when a route declares
 * it through `CustomerOperation.permission` and the matching RLS branch
 * ships, so the registry is a projection of the implemented routes and not a
 * second catalogue.
 *
 * Consumers: the staff-role directory (the Owner surface that lists and
 * grants custom-role permissions, in `src/staff-roles`) must be able to
 * answer "can this key be exercised at all?"; the web capability helpers and
 * the acceptance suites read that same answer instead of keeping their own
 * list.
 *
 * The Member, Membership, plan-read and financial bindings are all integrated
 * here: `periods.read`, `periods.generate` and `payments.read` are listed
 * because the financial routes declare them and the matching RLS branches
 * ship in `supabase/migrations/20261019220000_financial_permissions.sql`, so a
 * role that stores one of them exercises a real route.
 *
 * A key stays listed while the deployment rollout for it is disabled: a
 * stored grant is not an activated capability. This registry answers "is this
 * key bound to a route", not "is it switched on"; activation is the separate
 * decision of the rollout state (`RbacRolloutState`).
 */
export const implementedActions: readonly PermissionKey[] = Object.freeze([
  'cash.handover.read',
  'closures.manage',
  'members.archive',
  'members.create',
  'members.move',
  'members.read',
  'members.update',
  'memberships.create',
  'memberships.read',
  'memberships.update',
  'payments.collect',
  'payments.price.change',
  'payments.read',
  'payments.summary.read',
  'periods.generate',
  'periods.read',
  'plans.read',
  'receipts.find',
  'schedule.edit',
  'schedule.own.edit',
  'schedule.read',
] as const);

/** Whether a catalogue key is bound to an implemented route. */
export function isImplementedAction(key: PermissionKey): boolean {
  return implementedActions.includes(key);
}
