import { describe, expect, it } from 'vitest';

import { implementedActions, isImplementedAction } from './implemented-actions.js';
import {
  grantablePermissionKeys,
  isPermissionKey,
  permissionCatalog,
  type PermissionKey,
} from './permission-catalog.js';

/**
 * GYM-92 — the shared registry of catalogue keys that are bound to an
 * implemented route.
 *
 * The registry exists so role administration and the acceptance suites never
 * have to guess whether a catalogue key is exercisable. It must stay a
 * projection of the catalogue: no unknown key, no Owner-locked key, and no
 * duplicate.
 */
describe('implemented actions registry', () => {
  it('holds only grantable catalogue keys', () => {
    for (const key of implementedActions) {
      expect(isPermissionKey(key)).toBe(true);
      expect(permissionCatalog[key].grantable).toBe(true);
    }
  });

  it('holds every key exactly once and is frozen', () => {
    expect(new Set(implementedActions).size).toBe(implementedActions.length);
    expect(Object.isFrozen(implementedActions)).toBe(true);
  });

  it('answers the membership, member, plan and financial bindings without guessing', () => {
    // The financial actions are bound since GYM-93: the financial routes
    // declare them and their RLS branches ship with this slice.
    for (const key of ['periods.read', 'periods.generate', 'payments.read'] as const) {
      expect(isImplementedAction(key)).toBe(true);
    }
    // Owner-locked actions are never implemented for a custom role.
    for (const key of ['plans.create', 'plans.update'] as const) {
      expect(isImplementedAction(key)).toBe(false);
      expect(permissionCatalog[key].grantable).toBe(false);
    }
  });

  it('never lists a grantable key that no route binds', () => {
    const unbound = grantablePermissionKeys.filter(
      (key) => !isImplementedAction(key),
    );
    expect(unbound).toEqual([]);
  });

  it('exposes a stable, sorted view', () => {
    const sorted = [...implementedActions].sort((a, b) => a.localeCompare(b));
    expect([...implementedActions]).toEqual(sorted);
    const keys: readonly PermissionKey[] = implementedActions;
    expect(keys).toContain('memberships.read');
    expect(keys).toContain('memberships.create');
    expect(keys).toContain('memberships.update');
  });

  it('is the agreed superset of the GYM-82 staff-role copy', () => {
    // The owner-role work (GYM-82) carries its own version of this registry
    // without the membership keys. GYM-92's migration lands first in the
    // integration order, so this copy is the superset: on integration the
    // GYM-82 copy is deleted in favour of this one. The invariant that keeps
    // that integration safe is that nothing the GYM-82 copy holds is lost
    // here.
    const gym82Copy = [
      'members.create',
      'members.read',
      'members.update',
      'plans.read',
    ] as const satisfies readonly PermissionKey[];
    for (const key of gym82Copy) {
      expect(implementedActions).toContain(key);
    }
    expect(new Set(implementedActions)).toEqual(
      new Set<PermissionKey>([
        ...gym82Copy,
        'closures.manage',
        'members.archive',
        'members.move',
        'memberships.create',
        'memberships.read',
        'memberships.update',
        'payments.collect',
        'payments.price.change',
        'payments.read',
        'cash.handover.read',
        'payments.summary.read',
        'periods.generate',
        'periods.read',
        'receipts.find',
        'schedule.read',
        'schedule.edit',
        'schedule.own.edit',
      ]),
    );
    expect(implementedActions.length).toBe(gym82Copy.length + 17);
  });
});
