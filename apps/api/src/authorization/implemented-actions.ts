/**
 * Catalogue actions that an implemented route actually binds (GYM-82).
 *
 * A catalogue key is not a route binding. `permission-catalog.ts` declares what
 * a custom role may *store*; this file declares what an implemented route
 * *enforces* today. Keeping the two apart is what lets the role editor say
 * "grantable but not available yet" truthfully instead of advertising an action
 * no route honours.
 *
 * At this reviewed baseline the bound actions are the Member operations
 * (GYM-90) and the Plan reads (GYM-91). The Membership and Finance keys exist
 * in the catalogue, but their domain bindings land with GYM-92 and GYM-93, so
 * they are deliberately absent here.
 *
 * COORDINATION (GYM-82 / GYM-92): the parallel GYM-92 branch creates this same
 * file with the membership actions added. When GYM-92 integrates, its version
 * of this file supersedes this one and additionally binds `memberships.read`,
 * `memberships.create` and `memberships.update`; this copy must then be
 * deleted rather than kept as a competing registry. There is exactly one
 * implemented-actions registry in the codebase.
 */
import type { PermissionKey } from './permission-catalog.js';

export const implementedActions = [
  'members.read',
  'members.create',
  'members.update',
  'plans.read',
] as const;

export type ImplementedAction = (typeof implementedActions)[number];

const implemented = new Set<string>(implementedActions);

/** True when an implemented route binds this catalogue action. */
export function isImplementedAction(key: PermissionKey): boolean {
  return implemented.has(key);
}
