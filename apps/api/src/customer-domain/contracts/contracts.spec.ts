import { describe, expect, it } from 'vitest';
import type { customers } from '../../database/schema/index.js';
import type { Membership, MembershipPlan, Member, Page } from './resources.js';
import { toMember } from './resources.js';
import { formatMemberNumber } from './member-number.js';
import { displayedMemberNumber, memberCodeTerm } from '../validation/query.js';

/**
 * Compile-time proof of the frozen list envelope.
 *
 * `HasKey<T, K>` resolves to `true` only when `K` is a key of `T`, so these
 * two declarations fail typecheck if the envelope ever gains `total` or loses
 * `hasMore`. Runtime assertions below pin the produced key order.
 */
type HasKey<T, K extends PropertyKey> = K extends keyof T ? true : false;
type HasHasMore = HasKey<Page<unknown>, 'hasMore'>;
type HasTotal = HasKey<Page<unknown>, 'total'>;
const hasMoreIsRequired: HasHasMore = true;
const totalIsAbsent: HasTotal = false;

type ExactKeys<T, K extends PropertyKey> = Exclude<keyof T, K> extends never
  ? Exclude<K, keyof T> extends never
    ? true
    : false
  : false;
type PublicMemberKey =
  | 'id'
  | 'organizationId'
  | 'siteId'
  | 'memberNumber'
  | 'memberCode'
  | 'fullName'
  | 'firstName'
  | 'lastName'
  | 'phone'
  | 'email'
  | 'status'
  | 'photoVersion'
  | 'archivedAt'
  | 'createdAt'
  | 'updatedAt';
const memberKeysAreExact: ExactKeys<Member, PublicMemberKey> = true;

type CustomerRow = typeof customers.$inferSelect;

const memberRow: CustomerRow = {
  memberNumber: 1n,
  memberCode: 124,
  id: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
  siteId: '00000000-0000-4000-8000-000000000003',
  fullName: 'Amina Berrada',
  firstName: 'Amina',
  lastName: 'Berrada',
  phone: null,
  email: null,
  status: 'active',
  photoVersion: null,
  archivedAt: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-02T03:04:05.000Z'),
};

/**
 * A row carrying one property the public contract never publishes. The extra
 * property is attached without a fresh object literal so the mapper receives
 * exactly what a widened table row would carry.
 */
const rowWithInternalField = Object.assign({}, memberRow, {
  internalOnly: 'internal-only-value',
});

describe('frozen list envelope', () => {
  it('exposes hasMore and no total', () => {
    expect(hasMoreIsRequired).toBe(true);
    expect(totalIsAbsent).toBe(false);
  });
  it('produces exactly items, limit, offset and hasMore', () => {
    const page: Page<Member> = { items: [], limit: 25, offset: 0, hasMore: false };
    expect(Object.keys(page)).toEqual(['items', 'limit', 'offset', 'hasMore']);
    expect(page).not.toHaveProperty('total');
  });
  it('models the GYM-40 empty member list example exactly', () => {
    expect({
      items: [] as Member[],
      limit: 25,
      offset: 0,
      hasMore: false,
    } satisfies Page<Member>).toEqual({
      items: [],
      limit: 25,
      offset: 0,
      hasMore: false,
    });
  });
  it('applies the same envelope to plans and memberships', () => {
    const plans: Page<MembershipPlan> = {
      items: [],
      limit: 1,
      offset: 0,
      hasMore: true,
    };
    const memberships: Page<Membership> = {
      items: [],
      limit: 100,
      offset: 100000,
      hasMore: false,
    };
    expect(Object.keys(plans)).toEqual(['items', 'limit', 'offset', 'hasMore']);
    expect(Object.keys(memberships)).toEqual([
      'items',
      'limit',
      'offset',
      'hasMore',
    ]);
  });
});

describe('member public projection', () => {
  it('publishes exactly the fifteen public keys and drops unknown row properties', () => {
    const member = toMember(rowWithInternalField);
    expect(Object.keys(member).sort()).toEqual([
      'archivedAt',
      'createdAt',
      'email',
      'firstName',
      'fullName',
      'id',
      'lastName',
      'memberCode',
      'memberNumber',
      'organizationId',
      'phone',
      'photoVersion',
      'siteId',
      'status',
      'updatedAt',
    ]);
    expect(member).not.toHaveProperty('internalOnly');
    expect(memberKeysAreExact).toBe(true);
  });

  it.each([
    [1n, 'GT-000001'],
    [123456n, 'GT-123456'],
    [1234567n, 'GT-1234567'],
    [9223372036854775807n, 'GT-9223372036854775807'],
  ])('publishes member number %s in the displayed form that search accepts', (memberNumber, displayed) => {
    const member = toMember({ ...memberRow, memberNumber });
    expect(member.memberNumber).toBe(displayed);
    expect(displayedMemberNumber(member.memberNumber)).toBe(memberNumber);
    expect(formatMemberNumber(member.memberNumber)).toBe(displayed);
  });

  it('publishes the short code as a string next to the unchanged GT number', () => {
    const member = toMember(memberRow);
    expect(member.memberCode).toBe('124');
    expect(memberCodeTerm(member.memberCode)).toBe(124);
    expect(member.memberNumber).toMatch(/^GT-\d{6,}$/);
  });

  it('keeps nullable contacts null and converts timestamps to ISO strings', () => {
    const member = toMember(memberRow);
    expect(member.phone).toBeNull();
    expect(member.email).toBeNull();
    expect(member.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(member.updatedAt).toBe('2026-01-02T03:04:05.000Z');
  });

  it('maps present contact values and member status unchanged', () => {
    const member = toMember(
      Object.assign({}, memberRow, {
        phone: '+212612345678',
        email: 'amina@example.test',
        status: 'inactive',
      }),
    );
    expect(member.phone).toBe('+212612345678');
    expect(member.email).toBe('amina@example.test');
    expect(member.status).toBe('inactive');
    expect(Object.keys(member).sort()).toEqual([
      'archivedAt',
      'createdAt',
      'email',
      'firstName',
      'fullName',
      'id',
      'lastName',
      'memberCode',
      'memberNumber',
      'organizationId',
      'phone',
      'photoVersion',
      'siteId',
      'status',
      'updatedAt',
    ]);
  });
});
describe('member fullName compatibility projection', () => {
  it('keeps firstName and lastName as text for full-name-only members without splitting', () => {
    const member = toMember({
      ...memberRow,
      fullName: 'Fatima Zahra El Alami',
      firstName: null,
      lastName: null,
    });
    expect(member.fullName).toBe('Fatima Zahra El Alami');
    expect(member.firstName).toBe('Fatima Zahra El Alami');
    expect(member.lastName).toBe('');
  });

  it('preserves Arabic full names unchanged', () => {
    const member = toMember({
      ...memberRow,
      fullName: 'فاطمة الزهراء العلوي',
      firstName: null,
      lastName: null,
    });
    expect(member.fullName).toBe('فاطمة الزهراء العلوي');
    expect(member.firstName).toBe('فاطمة الزهراء العلوي');
    expect(member.lastName).toBe('');
  });
});
