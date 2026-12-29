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

type Lacks<T, K extends PropertyKey> = Extract<keyof T, K> extends never ? true : false;
type Allows<T, K extends PropertyKey> = [K] extends [keyof T] ? true : false;
type AllTrue<T extends readonly true[]> = T;

export type UngrantedColumnsAreNotWritable = AllTrue<[
  Lacks<MemberInsert, 'id' | 'createdAt' | 'updatedAt'>,
  Lacks<MemberUpdate, 'id' | 'createdAt' | 'organizationId' | 'siteId'>,
  Lacks<MembershipPlanInsert, 'id' | 'createdAt' | 'updatedAt'>,
  Lacks<MembershipPlanUpdate, 'id' | 'createdAt' | 'organizationId'>,
  Lacks<MembershipInsert, 'id' | 'createdAt' | 'updatedAt' | 'memberId' | 'planId'>,
  Lacks<MembershipUpdate, 'id' | 'createdAt' | 'organizationId' | 'siteId' | 'customerId' | 'memberId' | 'planId'>,
]>;

export type GrantedColumnsAreWritable = AllTrue<[
  Allows<MemberInsert, 'organizationId' | 'siteId' | 'firstName' | 'lastName' | 'phone' | 'email' | 'status'>,
  Allows<MemberUpdate, 'updatedAt'>,
  Allows<MembershipPlanInsert, 'organizationId' | 'isActive' | 'price'>,
  Allows<MembershipPlanUpdate, 'updatedAt'>,
  Allows<MembershipInsert, 'customerId' | 'membershipPlanId' | 'startDate'>,
  Allows<MembershipUpdate, 'membershipPlanId' | 'updatedAt'>,
]>;

const site = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const member = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const plan = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const org = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const now = new Date('2026-10-05T00:00:00.000Z');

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
