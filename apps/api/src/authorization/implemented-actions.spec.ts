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

  it('answers the membership, member and plan bindings without guessing', () => {
    for (const key of implementedActions) {
      expect(isImplementedAction(key)).toBe(true);
    }
    // Financial actions have no bound route yet: GYM-93 owns them.
    for (const key of ['periods.read', 'periods.generate', 'payments.read'] as const) {
      expect(isImplementedAction(key)).toBe(false);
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
    expect(unbound).toEqual(['periods.read', 'periods.generate', 'payments.read']);
  });

  it('exposes a stable, sorted view', () => {
    const sorted = [...implementedActions].sort((a, b) => a.localeCompare(b));
    expect([...implementedActions]).toEqual(sorted);
    const keys: readonly PermissionKey[] = implementedActions;
    expect(keys).toContain('memberships.read');
    expect(keys).toContain('memberships.create');
    expect(keys).toContain('memberships.update');
  });
});
