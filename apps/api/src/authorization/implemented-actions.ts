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
 * At the reviewed GYM-82 baseline the bound actions are the Member operations
 * (GYM-90) and the Plan reads (GYM-91). The Membership and Finance keys exist
 * in the catalogue, but their domain bindings land with GYM-92 and GYM-93, so
 * they are deliberately absent here.
 *
 * COORDINATION (GYM-82 / GYM-92): the parallel GYM-92 branch carries this same
 * file with the membership actions added, and its copy is the agreed superset.
 * On integration GYM-92's copy is KEPT and this file is DELETED: there is
 * exactly one implemented-actions registry in the codebase. The exported names,
 * the frozen `readonly PermissionKey[]` shape and the helper semantics are
 * identical on both sides, so the superseding file is a drop-in replacement
 * and every registry-relative test passes with either registry in the tree.
 */
export const implementedActions: readonly PermissionKey[] = Object.freeze([
  'members.create',
  'members.read',
  'members.update',
  'plans.read',
] as const);

/** Whether a catalogue key is bound to an implemented route. */
export function isImplementedAction(key: PermissionKey): boolean {
  return implementedActions.includes(key);
}
