import { describe, expect, it } from 'vitest';

import {
  isGrantablePermissionKey,
  permissionKeys,
} from '../authorization/permission-catalog.js';
import {
  permissionMetadataKeys,
  permissionRequirementFor,
} from './permission-metadata.js';

/**
 * The prerequisites and limits the role editor publishes (GYM-82).
 *
 * They are read from the routes that bind each key, so this suite pins them
 * against the services that declare them:
 *  - `members.create` / `members.update` also require `members.read`
 *    (`apps/api/src/members/members-write.service.ts`);
 *  - `memberships.create` also requires `memberships.read` and the
 *    cross-resource `members.read` and `plans.read`
 *    (`apps/api/src/memberships/memberships-write.service.ts`);
 *  - `memberships.update` also requires `memberships.read`, and a custom role
 *    may change the recorded status only.
 */
describe('permission requirements (GYM-82)', () => {
  it('describes what the member operations need', () => {
    expect(permissionRequirementFor('members.read').requires).toEqual([]);
    expect(permissionRequirementFor('members.create').requires).toEqual([
      'members.read',
    ]);
    expect(permissionRequirementFor('members.update').requires).toEqual([
      'members.read',
    ]);
    expect(permissionRequirementFor('members.move').requires).toEqual([
      'members.read',
    ]);
    expect(permissionRequirementFor('members.archive').requires).toEqual([
      'members.read',
    ]);
  });

  it('describes what the membership operations need', () => {
    expect(permissionRequirementFor('memberships.read').requires).toEqual([]);
    expect(permissionRequirementFor('memberships.create').requires).toEqual([
      'memberships.read',
      'members.read',
      'plans.read',
    ]);
    expect(permissionRequirementFor('memberships.update').requires).toEqual([
      'memberships.read',
    ]);
  });

  it('states the limit the membership update has today', () => {
    const limitation = permissionRequirementFor('memberships.update').limitation;
    expect(limitation).toBeTypeOf('string');
    expect(limitation).toMatch(/status/i);
    expect(limitation).toMatch(/plan or a date correction is refused/i);
    expect(permissionRequirementFor('members.move').limitation).toMatch(
      /both the current site and the new site/i,
    );
    for (const key of permissionKeys) {
      if (key === 'memberships.update' || key === 'members.move' || key === 'receipts.find') continue;
      expect(permissionRequirementFor(key).limitation).toBeNull();
    }
  });

  it('names only real, grantable catalogue keys', () => {
    for (const key of permissionKeys) {
      const requirement = permissionRequirementFor(key);
      for (const required of requirement.requires) {
        expect(permissionKeys).toContain(required);
        expect(isGrantablePermissionKey(required)).toBe(true);
      }
      // A prerequisite is never the key itself.
      expect(requirement.requires).not.toContain(key);
    }
  });

  it('covers every catalogue key the editor presents', () => {
    expect(permissionMetadataKeys).toEqual([...permissionKeys]);
    for (const key of permissionMetadataKeys) {
      expect(permissionRequirementFor(key)).toBeDefined();
    }
  });
});
