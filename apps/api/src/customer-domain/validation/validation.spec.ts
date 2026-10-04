import { describe, expect, it } from 'vitest';
import * as scalar from './scalars.js';
import { rawCustomerQuery } from './query.js';
import {
  createMember,
  createPlan,
  createMembership,
  patchMember,
  patchPlan,
  patchMembership,
  mergedMembershipDates,
  memberQuery,
  planQuery,
  membershipQuery,
} from './resources.js';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
describe('customer scalar contracts', () => {
  it('normalizes UUID and validates organization header', () => {
    expect(scalar.uuid(id.toUpperCase())).toBe(id);
    expect(scalar.organizationHeader(id)).toBe(id);
  });
  it.each([undefined, null, '', 'not-uuid', ` ${id}`, [id, id], `${id},${id}`])(
    'rejects invalid organization header %j',
    (value) => expect(() => scalar.organizationHeader(value)).toThrow(),
  );
  it('trims bounded names', () => {
    expect(scalar.memberName(' Amina ')).toBe('Amina');
    expect(scalar.planName(' Monthly ')).toBe('Monthly');
    expect(scalar.memberName('a'.repeat(100))).toHaveLength(100);
  });
  it.each(['', ' ', 'a'.repeat(101), null])(
    'rejects invalid member name %j',
    (value) => expect(() => scalar.memberName(value)).toThrow(),
  );
  it.each(['05', '06', '07'])('normalizes Moroccan %s numbers', (prefix) =>
    expect(scalar.phone(` (${prefix})12-34 56 78 `)).toBe(
      `+212${prefix.slice(1)}12345678`,
    ),
  );
  it('preserves international phone', () =>
    expect(scalar.phone('+33123456789')).toBe('+33123456789'));
  it.each([
    '',
    ' ',
    '0812345678',
    '061234567',
    '+012345678',
    '33123456789',
    '+33123456789ext2',
    '+33123456789x',
    '+3312\t3456789',
    '+1234567',
    '+1234567890123456',
  ])('rejects phone %j', (value) =>
    expect(() => scalar.phone(value)).toThrow(),
  );
  it('preserves local email case and normalizes domain', () =>
    expect(scalar.email(' Amina.Test@EXAMPLE.COM ')).toBe(
      'Amina.Test@example.com',
    ));
  it.each([
    '',
    'a@',
    '@example.com',
    'a@@example.com',
    'a b@example.com',
    'a..b@example.com',
    '.a@example.com',
    'a@-example.com',
    'a@example..com',
    'é@example.com',
    'a@example',
    `${'a'.repeat(65)}@example.com`,
  ])('rejects email %j', (value) =>
    expect(() => scalar.email(value)).toThrow(),
  );
  it.each(['0.00', '250.00', '9999999999.99'])(
    'preserves decimal %s',
    (value) => expect(scalar.price(value)).toBe(value),
  );
  it.each([
    250,
    '250',
    '250.0',
    '2.5e2',
    '1.001',
    '-1.00',
    'NaN',
    '10000000000.00',
    '01.00',
    ' 1.00',
  ])('rejects decimal %j', (value) =>
    expect(() => scalar.price(value)).toThrow(),
  );
  it.each(['2026-02-28', '2024-02-29', '0099-01-01'])(
    'accepts date %s',
    (value) => expect(scalar.date(value)).toBe(value),
  );
  it.each([
    '2026-02-30',
    '2025-02-29',
    '2026-13-01',
    '2026-2-01',
    '0000-01-01',
    '2026-01-01T00:00:00Z',
  ])('rejects date %s', (value) => expect(() => scalar.date(value)).toThrow());
  it('accepts inclusive equal dates and rejects reversed range', () => {
    expect(() => scalar.dateRange('2026-01-01', '2026-01-01')).not.toThrow();
    expect(() => scalar.dateRange('2026-02-01', '2026-01-01')).toThrow();
  });
});
describe('request contracts', () => {
  it('preserves repeated parameters from the raw URL', () => {
    expect(() =>
      memberQuery(rawCustomerQuery('/members?siteId=' + id + '&siteId=' + id)),
    ).toThrow();
    expect(memberQuery(rawCustomerQuery('/members'))).toEqual({
      limit: 25,
      offset: 0,
    });
  });
  it('applies create defaults and distinguishes nullable PATCH from omission', () => {
    expect(
      createMember({ siteId: id, firstName: ' A ', lastName: ' B ' }),
    ).toMatchObject({ phone: null, email: null, status: 'active' });
    expect(patchMember({ phone: null })).toEqual({ phone: null });
    expect(patchMember({ firstName: ' New ' })).toEqual({ firstName: 'New' });
    expect(patchPlan({ description: null })).toEqual({ description: null });
    for (const description of [undefined, null, '', ' ']) {
      expect(
        createPlan({
          name: 'Plan',
          durationMonths: 1,
          price: '250.00',
          ...(description === undefined ? {} : { description }),
        }).description,
      ).toBeNull();
    }
  });
  it.each([
    null,
    [],
    'value',
    1,
    {},
    { organizationId: id },
    { id },
    { siteId: id },
    { memberId: id },
    { customerId: id },
    { createdAt: 'now' },
    { updatedAt: 'now' },
    { firstName: null },
    { phone: undefined },
    { status: 'unknown' },
  ])('rejects member PATCH %j', (body) =>
    expect(() => patchMember(body)).toThrow(),
  );
  it('validates resource-specific fields', () => {
    expect(() =>
      createPlan({ name: 'P', durationMonths: 0, price: '0.00' }),
    ).toThrow();
    expect(() =>
      createPlan({
        name: 'P',
        durationMonths: 1,
        price: '0.00',
        organizationId: id,
      }),
    ).toThrow();
    expect(() => patchPlan({ description: 'a'.repeat(2001) })).toThrow();
    expect(() => patchPlan({ isActive: 'true' })).toThrow();
    expect(() => patchPlan({ currency: 'mad' })).toThrow();
    expect(() => patchMembership({ memberId: id })).toThrow();
    expect(() => patchMembership({ status: 'inactive' })).toThrow();
    expect(
      createMembership({
        siteId: id,
        memberId: id,
        planId: id,
        startDate: '2026-01-01',
        endDate: '2026-01-01',
      }).status,
    ).toBe('active');
    expect(() =>
      mergedMembershipDates(
        { startDate: '2026-01-01', endDate: '2026-01-31' },
        patchMembership({ startDate: '2026-02-01' }),
      ),
    ).toThrow();
  });
  it('validates pagination boundaries and filters', () => {
    expect(memberQuery({})).toEqual({ limit: 25, offset: 0 });
    expect(memberQuery({ limit: '1', offset: '0', siteId: id })).toMatchObject({
      limit: 1,
      offset: 0,
      siteId: id,
    });
    expect(memberQuery({ limit: '100', offset: '100000' })).toEqual({
      limit: 100,
      offset: 100000,
    });
    expect(planQuery({ isActive: 'false' })).toMatchObject({ isActive: false });
    expect(
      membershipQuery({ memberId: id, planId: id, status: 'expired' }),
    ).toMatchObject({ memberId: id, planId: id, status: 'expired' });
  });
  it.each([
    { limit: '0' },
    { limit: '101' },
    { offset: '-1' },
    { offset: '100001' },
    { limit: '1.5' },
    { limit: '' },
    { limit: ['1', '2'] },
    { unknown: 'x' },
    { status: 'expired' },
  ])('rejects query %j', (query) => expect(() => memberQuery(query)).toThrow());
  it('rejects repeated raw query parameters before they can collapse', () =>
    expect(() =>
      memberQuery(new URLSearchParams('limit=1&limit=2')),
    ).toThrow());
});
