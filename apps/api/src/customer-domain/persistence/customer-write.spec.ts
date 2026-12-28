import { describe, expect, it } from 'vitest';
import {
  createMember,
  createMembership,
  createPlan,
  patchMember,
  patchMembership,
  patchPlan,
} from '../validation/resources.js';
import {
  memberInsert,
  memberUpdate,
  membershipInsert,
  membershipPlanInsert,
  membershipPlanUpdate,
  membershipUpdate,
  type MemberInsert,
  type MemberUpdate,
  type MembershipInsert,
  type MembershipPlanInsert,
  type MembershipPlanUpdate,
  type MembershipUpdate,
} from './customer-write.js';

/**
 * Compile-time proof that the restricted persistence shapes cannot carry a
 * generated or ungranted column. `HasKey<T, K>` is `true` only when `K` is a
 * key of `T`, so each declaration below fails typecheck if a forbidden column is
 * ever added back to an accepted shape.
 */
/**
 * Compile-time proof that the restricted persistence shapes cannot carry a
 * generated or ungranted column. `HasKey<T, K>` resolves to `true` only when
 * `K` is a key of `T`, so each `const` below fails typecheck if a forbidden
 * column is ever added back to an accepted shape.
 */
type HasKey<T, K extends PropertyKey> = K extends keyof T ? true : false;

// Generated columns exist on every table and must never be writable.
const memberInsertHasId: HasKey<MemberInsert, 'id'> = false;
const memberInsertHasCreatedAt: HasKey<MemberInsert, 'createdAt'> = false;
const memberInsertHasUpdatedAt: HasKey<MemberInsert, 'updatedAt'> = false;
const memberUpdateHasId: HasKey<MemberUpdate, 'id'> = false;
const memberUpdateHasCreatedAt: HasKey<MemberUpdate, 'createdAt'> = false;
const memberUpdateHasOrganizationId: HasKey<MemberUpdate, 'organizationId'> = false;
const memberUpdateHasSiteId: HasKey<MemberUpdate, 'siteId'> = false;

const planInsertHasId: HasKey<MembershipPlanInsert, 'id'> = false;
const planInsertHasCreatedAt: HasKey<MembershipPlanInsert, 'createdAt'> = false;
const planInsertHasUpdatedAt: HasKey<MembershipPlanInsert, 'updatedAt'> = false;
const planUpdateHasId: HasKey<MembershipPlanUpdate, 'id'> = false;
const planUpdateHasCreatedAt: HasKey<MembershipPlanUpdate, 'createdAt'> = false;
const planUpdateHasOrganizationId: HasKey<MembershipPlanUpdate, 'organizationId'> = false;

const membershipInsertHasId: HasKey<MembershipInsert, 'id'> = false;
const membershipInsertHasCreatedAt: HasKey<MembershipInsert, 'createdAt'> = false;
const membershipInsertHasUpdatedAt: HasKey<MembershipInsert, 'updatedAt'> = false;
const membershipInsertHasMemberId: HasKey<MembershipInsert, 'memberId'> = false;
const membershipInsertHasPlanId: HasKey<MembershipInsert, 'planId'> = false;
const membershipUpdateHasId: HasKey<MembershipUpdate, 'id'> = false;
const membershipUpdateHasCreatedAt: HasKey<MembershipUpdate, 'createdAt'> = false;
const membershipUpdateHasOrganizationId: HasKey<MembershipUpdate, 'organizationId'> = false;
const membershipUpdateHasSiteId: HasKey<MembershipUpdate, 'siteId'> = false;
const membershipUpdateHasCustomerId: HasKey<MembershipUpdate, 'customerId'> = false;
const membershipUpdateHasMemberId: HasKey<MembershipUpdate, 'memberId'> = false;
const membershipUpdateHasPlanId: HasKey<MembershipUpdate, 'planId'> = false;

// The granted keys must remain present, so the negative proofs above cannot
// pass merely because a shape was emptied out.
const memberInsertHasOrganizationId: HasKey<MemberInsert, 'organizationId'> = true;
const memberInsertHasSiteId: HasKey<MemberInsert, 'siteId'> = true;
const memberInsertHasFirstName: HasKey<MemberInsert, 'firstName'> = true;
const memberInsertHasLastName: HasKey<MemberInsert, 'lastName'> = true;
const memberInsertHasPhone: HasKey<MemberInsert, 'phone'> = true;
const memberInsertHasEmail: HasKey<MemberInsert, 'email'> = true;
const memberInsertHasStatus: HasKey<MemberInsert, 'status'> = true;
const memberUpdateHasUpdatedAt: HasKey<MemberUpdate, 'updatedAt'> = true;
const planInsertHasOrganizationId: HasKey<MembershipPlanInsert, 'organizationId'> = true;
const planInsertHasIsActive: HasKey<MembershipPlanInsert, 'isActive'> = true;
const planInsertHasPrice: HasKey<MembershipPlanInsert, 'price'> = true;
const planUpdateHasUpdatedAt: HasKey<MembershipPlanUpdate, 'updatedAt'> = true;
const membershipInsertHasCustomerId: HasKey<MembershipInsert, 'customerId'> = true;
const membershipInsertHasMembershipPlanId: HasKey<MembershipInsert, 'membershipPlanId'> = true;
const membershipInsertHasStartDate: HasKey<MembershipInsert, 'startDate'> = true;
const membershipUpdateHasMembershipPlanId: HasKey<MembershipUpdate, 'membershipPlanId'> = true;
const membershipUpdateHasUpdatedAt: HasKey<MembershipUpdate, 'updatedAt'> = true;

const forbiddenKeys: boolean[] = [
  memberInsertHasId,
  memberInsertHasCreatedAt,
  memberInsertHasUpdatedAt,
  memberUpdateHasId,
  memberUpdateHasCreatedAt,
  memberUpdateHasOrganizationId,
  memberUpdateHasSiteId,
  planInsertHasId,
  planInsertHasCreatedAt,
  planInsertHasUpdatedAt,
  planUpdateHasId,
  planUpdateHasCreatedAt,
  planUpdateHasOrganizationId,
  membershipInsertHasId,
  membershipInsertHasCreatedAt,
  membershipInsertHasUpdatedAt,
  membershipInsertHasMemberId,
  membershipInsertHasPlanId,
  membershipUpdateHasId,
  membershipUpdateHasCreatedAt,
  membershipUpdateHasOrganizationId,
  membershipUpdateHasSiteId,
  membershipUpdateHasCustomerId,
  membershipUpdateHasMemberId,
  membershipUpdateHasPlanId,
];

const grantedKeys: boolean[] = [
  memberInsertHasOrganizationId,
  memberInsertHasSiteId,
  memberInsertHasFirstName,
  memberInsertHasLastName,
  memberInsertHasPhone,
  memberInsertHasEmail,
  memberInsertHasStatus,
  memberUpdateHasUpdatedAt,
  planInsertHasOrganizationId,
  planInsertHasIsActive,
  planInsertHasPrice,
  planUpdateHasUpdatedAt,
  membershipInsertHasCustomerId,
  membershipInsertHasMembershipPlanId,
  membershipInsertHasStartDate,
  membershipUpdateHasMembershipPlanId,
  membershipUpdateHasUpdatedAt,
];

const site = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const member = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const plan = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const org = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const now = new Date('2026-10-05T00:00:00.000Z');

describe('restricted persistence shapes', () => {
  it('proves generated and ungranted columns are not keys of any shape', () => {
    expect(forbiddenKeys).toEqual(forbiddenKeys.map(() => false));
    expect(grantedKeys).toEqual(grantedKeys.map(() => true));
  });
});

describe('member persistence builders', () => {
  it('inserts exactly the granted columns', () => {
    const request = createMember({
      siteId: site,
      firstName: ' Synthetic ',
      lastName: ' Member ',
      phone: '0612345678',
    });
    expect(memberInsert(org, request)).toEqual({
      organizationId: org,
      siteId: site,
      fullName: 'Synthetic Member',
      firstName: 'Synthetic',
      lastName: 'Member',
      phone: '+212612345678',
      email: null,
      status: 'active',
    });
    expect(Object.keys(memberInsert(org, request)).sort()).toEqual(
      ['email', 'firstName', 'fullName', 'lastName', 'organizationId', 'phone', 'siteId', 'status'].sort(),
    );
  });
  it('updates only patched fields and always sets a server timestamp', () => {
    expect(memberUpdate(patchMember({ firstName: ' New ' }), now)).toEqual({
      firstName: 'New',
      updatedAt: now,
    });
    expect(memberUpdate(patchMember({ phone: null }), now)).toEqual({
      phone: null,
      updatedAt: now,
    });
    // Omission is preserved: no key appears that the request did not send.
    expect(Object.keys(memberUpdate(patchMember({ status: 'inactive' }), now)).sort())
      .toEqual(['status', 'updatedAt']);
  });
  it('drops ungranted columns even when the caller smuggles them in', () => {
    const smuggled = {
      firstName: 'Synthetic',
      organizationId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      siteId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      id: '99999999-9999-4999-8999-999999999999',
      createdAt: now,
      notes: 'not a column',
    };
    const result = memberUpdate(
      smuggled as unknown as Parameters<typeof memberUpdate>[0],
      now,
    );
    expect(result).toEqual({ firstName: 'Synthetic', updatedAt: now });
    expect(Object.keys(result).sort()).toEqual(['firstName', 'updatedAt']);
    const inserted = memberInsert('ffffffff-ffff-4fff-8fff-ffffffffffff', {
      ...smuggled,
    } as unknown as Parameters<typeof memberInsert>[1]);
    expect(inserted.organizationId).toBe('ffffffff-ffff-4fff-8fff-ffffffffffff');
    expect(Object.keys(inserted).sort()).toEqual([
      'email', 'firstName', 'fullName', 'lastName', 'organizationId', 'phone', 'siteId', 'status',
    ]);
  });
});

describe('membership plan persistence builders', () => {
  it('inserts exactly the granted columns', () => {
    const request = createPlan({
      name: ' Monthly ',
      durationMonths: 1,
      price: '250.00',
    });
    expect(membershipPlanInsert(org, request)).toEqual({
      organizationId: org,
      name: 'Monthly',
      description: null,
      durationMonths: 1,
      price: '250.00',
      currency: 'MAD',
      isActive: true,
    });
  });
  it('updates only patched fields and always sets a server timestamp', () => {
    expect(membershipPlanUpdate(patchPlan({ description: null }), now)).toEqual({
      description: null,
      updatedAt: now,
    });
    expect(
      Object.keys(membershipPlanUpdate(patchPlan({ price: '300.00' }), now)).sort(),
    ).toEqual(['price', 'updatedAt']);
  });
  it('drops id, createdAt and organizationId from updates', () => {
    const result = membershipPlanUpdate(
      {
        name: 'Annual',
        id: '99999999-9999-4999-8999-999999999999',
        createdAt: now,
        organizationId: org,
      } as unknown as Parameters<typeof membershipPlanUpdate>[0],
      now,
    );
    expect(result).toEqual({ name: 'Annual', updatedAt: now });
  });
});

describe('membership persistence builders', () => {
  const request = () =>
    createMembership({
      siteId: site,
      memberId: member,
      planId: plan,
      startDate: '2026-10-01',
      endDate: '2026-10-31',
    });
  it('maps public memberId and planId to canonical persistence columns', () => {
    expect(membershipInsert(org, request())).toEqual({
      organizationId: org,
      siteId: site,
      customerId: member,
      membershipPlanId: plan,
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      status: 'active',
    });
    const inserted = membershipInsert(org, request());
    expect(inserted).not.toHaveProperty('memberId');
    expect(inserted).not.toHaveProperty('planId');
  });
  it('updates only patched fields and always sets a server timestamp', () => {
    expect(membershipUpdate(patchMembership({ status: 'suspended' }), now)).toEqual({
      status: 'suspended',
      updatedAt: now,
    });
    expect(
      Object.keys(membershipUpdate(patchMembership({ planId: plan }), now)).sort(),
    ).toEqual(['membershipPlanId', 'updatedAt']);
    // The public planId must not survive into the persistence shape.
    expect(membershipUpdate(patchMembership({ planId: plan }), now))
      .not.toHaveProperty('planId');
  });
  it('drops immutable identity columns from updates', () => {
    const result = membershipUpdate(
      {
        startDate: '2026-11-01',
        organizationId: org,
        siteId: site,
        customerId: member,
        memberId: member,
        id: '99999999-9999-4999-8999-999999999999',
        createdAt: now,
      } as unknown as Parameters<typeof membershipUpdate>[0],
      now,
    );
    expect(result).toEqual({ startDate: '2026-11-01', updatedAt: now });
  });
});
describe('member fullName persistence', () => {
  it('stores full-name-only members with null firstName and lastName without splitting', () => {
    const request = createMember({ siteId: site, fullName: '  Fatima Zahra El Alami  ' });
    expect(memberInsert(org, request)).toEqual({
      organizationId: org,
      siteId: site,
      fullName: 'Fatima Zahra El Alami',
      firstName: null,
      lastName: null,
      phone: null,
      email: null,
      status: 'active',
    });
  });

  it('preserves legacy firstName/lastName when fullName is unchanged on update and clears them when edited', () => {
    const legacy = { fullName: 'Amine Benali', firstName: 'Amine', lastName: 'Benali' };
    expect(memberUpdate(patchMember({ fullName: 'Amine Benali', phone: '0612345678' }), now, legacy)).toEqual({
      phone: '+212612345678',
      updatedAt: now,
    });
    expect(memberUpdate(patchMember({ fullName: 'Amine El Alami' }), now, legacy)).toEqual({
      fullName: 'Amine El Alami',
      firstName: null,
      lastName: null,
      updatedAt: now,
    });
    expect(memberUpdate(patchMember({ firstName: 'Omar' }), now, legacy)).toEqual({
      fullName: 'Omar Benali',
      firstName: 'Omar',
      updatedAt: now,
    });
  });
});
