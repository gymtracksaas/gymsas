import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CustomerDomainError } from '../errors/customer-domain.error.js';
import * as scalar from './scalars.js';
import { displayedMemberNumber, memberCodeTerm, phoneLastDigits, rawCustomerQuery } from './query.js';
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
  membershipDetailQuery,
  coveragePreviewInput,
  coverageAssignInput,
} from './resources.js';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const phoneNumbers = JSON.parse(
  readFileSync(new URL('../../../../../tests/fixtures/phone-numbers.json', import.meta.url), 'utf8'),
) as { accepted: [string, string][]; rejected: string[] };
describe('customer scalar contracts', () => {
  it('normalizes UUID and validates organization header', () => {
    expect(scalar.uuid(id.toUpperCase())).toBe(id);
    expect(scalar.organizationHeader(id)).toBe(id);
  });
  it.each([undefined, null, '', 'not-uuid', ` ${id}`, [id, id], `${id},${id}`])(
    'rejects invalid organization header %j',
    (value) => expect(() => scalar.organizationHeader(value)).toThrow(),
  );
  describe('canonical UUID version and variant contract', () => {
    const versioned = (version: string) =>
      `aaaaaaaa-aaaa-${version}aaa-8aaa-aaaaaaaaaaaa`;
    const variant = (nibble: string) =>
      `aaaaaaaa-aaaa-4aaa-${nibble}aaa-aaaaaaaaaaaa`;
    it.each(['1', '2', '3', '4', '5', '6', '7', '8'])(
      'accepts UUID version %s',
      (v) => {
        const value = versioned(v);
        expect(scalar.uuid(value)).toBe(value);
        expect(scalar.uuid(value.toUpperCase())).toBe(value);
      },
    );
    it.each(['8', '9', 'a', 'b', 'A', 'B'])(
      'accepts RFC variant nibble %s',
      (n) => {
        expect(scalar.uuid(variant(n))).toBe(variant(n).toLowerCase());
      },
    );
    it('normalizes uppercase input to lowercase', () => {
      const upper = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';
      expect(scalar.uuid(upper)).toBe('3f2504e0-4f89-41d3-9a0c-0305e82c3301');
    });
    it.each([
      ['version 0', versioned('0')],
      ['version 9', versioned('9')],
      ['version f', versioned('f')],
      ['version F', versioned('F')],
    ])('rejects UUID with %s', (_label, value) =>
      expect(() => scalar.uuid(value)).toThrow(),
    );
    it.each([
      ['variant 0', variant('0')],
      ['variant 1', variant('1')],
      ['variant 7', variant('7')],
      ['variant c', variant('c')],
      ['variant C', variant('C')],
      ['variant f', variant('f')],
      ['nil UUID', '00000000-0000-0000-0000-000000000000'],
    ])('rejects UUID with %s', (_label, value) =>
      expect(() => scalar.uuid(value)).toThrow(),
    );
    it('rejects compact, whitespace-padded and malformed-length forms', () => {
      expect(() => scalar.uuid(id.replaceAll('-', ''))).toThrow();
      expect(() => scalar.uuid(id.toUpperCase().replaceAll('-', ''))).toThrow();
      expect(() => scalar.uuid(` ${id}`)).toThrow();
      expect(() => scalar.uuid(`${id} `)).toThrow();
      expect(() => scalar.uuid(`\t${id}\n`)).toThrow();
      expect(() => scalar.uuid(id.slice(0, -1))).toThrow();
      expect(() => scalar.uuid(`${id}0`)).toThrow();
      expect(() => scalar.uuid(`${id}-${id}`)).toThrow();
    });
    it('rejects non-string and repeated organization header values', () => {
      for (const value of [5, true, { id }, [[id]]]) {
        expect(() => scalar.organizationHeader(value)).toThrow();
      }
    });
    it('keeps the exported pattern in sync with runtime behaviour', () => {
      for (const value of [
        versioned('1'),
        versioned('8'),
        variant('B'),
        '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
        'AAAAAAAA-AAAA-1AAA-8AAA-AAAAAAAAAAAA',
      ]) {
        expect(scalar.UUID_PATTERN.test(value)).toBe(true);
      }
      for (const value of [
        versioned('0'),
        versioned('9'),
        variant('c'),
        variant('C'),
        id.replaceAll('-', ''),
      ]) {
        expect(scalar.UUID_PATTERN.test(value)).toBe(false);
      }
    });
  });
  it('trims bounded names', () => {
    expect(scalar.memberName(' Amina ')).toBe('Amina');
    expect(scalar.planName(' Monthly ')).toBe('Monthly');
    expect(scalar.memberName('a'.repeat(100))).toHaveLength(100);
  });
  it.each(['', ' ', 'a'.repeat(101), null])(
    'rejects invalid member name %j',
    (value) => expect(() => scalar.memberName(value)).toThrow(),
  );
  it.each(phoneNumbers.accepted)('normalizes phone %j to %s', (input, stored) =>
    expect(scalar.phone(input)).toBe(stored),
  );
  it.each(phoneNumbers.rejected.map((value) => [value]))('rejects phone %j', (value) =>
    expect(() => scalar.phone(value)).toThrow(CustomerDomainError),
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
  it('keeps confirmed duplicates only when a member is created with valid, distinct ids', () => {
    const member = { siteId: id, firstName: 'A', lastName: 'B' };
    expect(createMember(member)).not.toHaveProperty('confirmedDuplicateIds');
    expect(createMember({ ...member, confirmedDuplicateIds: [] }).confirmedDuplicateIds).toEqual([]);
    expect(createMember({ ...member, confirmedDuplicateIds: [id.toUpperCase()] }).confirmedDuplicateIds).toEqual([id]);
    for (const confirmedDuplicateIds of [null, id, ['x'], [id, id.toUpperCase()], Array.from({ length: 6 }, () => id)]) {
      expect(() => createMember({ ...member, confirmedDuplicateIds })).toThrow();
    }
    expect(() => patchMember({ firstName: 'A', confirmedDuplicateIds: [] })).toThrow();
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
    expect(planQuery({ siteId: id })).toMatchObject({ offersFor: { siteId: id, memberId: null } });
    expect(planQuery({ siteId: id, memberId: id })).toMatchObject({ offersFor: { siteId: id, memberId: id } });
    expect(planQuery({ memberId: id })).toMatchObject({ offersFor: { siteId: null, memberId: id } });
    expect(planQuery({ include: 'offers' })).toMatchObject({ offersFor: { siteId: null, memberId: null } });
    expect(planQuery({})).not.toHaveProperty('offersFor');
    for (const query of [{ include: 'relations' }, { memberId: 'x' }]) expect(() => planQuery(query)).toThrow();
    expect(
      membershipQuery({ memberId: id, status: 'expired' }),
    ).toMatchObject({ memberId: id, status: 'expired' });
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
  it('allows the two includes of the member list, and search only with a term', () => {
    expect(memberQuery({ q: 'Alami', include: 'search' })).toMatchObject({ q: 'Alami', include: 'search' });
    expect(memberQuery({ include: 'membership-summary' })).toMatchObject({ include: 'membership-summary' });
    expect(memberQuery({ q: 'Alami' })).not.toHaveProperty('include');
    for (const include of ['', 'all', 'Search', 'profile', ['search']]) {
      expect(() => memberQuery({ q: 'Alami', include })).toThrow();
    }
    expect(() => memberQuery({ include: 'search' })).toThrow();
    expect(() => memberQuery({ q: '   ', include: 'search' })).toThrow();
    expect(() => memberQuery(new URLSearchParams('q=Alami&include=search&include=search'))).toThrow();
  });
  it('accepts the coverage filter with its single value', () => {
    expect(memberQuery({ coverage: 'none' })).toMatchObject({ coverage: 'none' });
    for (const coverage of ['', 'all', 'None', ['none']]) {
      expect(() => memberQuery({ coverage })).toThrow();
    }
  });
  it('parses bulk coverage preview and save bodies strictly', () => {
    const ids = Array.from({ length: 500 }, (_, index) =>
      `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
    expect(coveragePreviewInput({
      planId: id.toUpperCase(),
      endDate: '2099-12-31',
      selection: { memberIds: [id.toUpperCase()] },
    })).toEqual({
      planId: id,
      endDate: '2099-12-31',
      selection: { kind: 'ids', memberIds: [id] },
    });
    expect(coveragePreviewInput({
      planId: id,
      endDate: '2027-04-30',
      selection: { filter: { q: '  Amina ', siteId: id, status: 'active', coverage: 'none' } },
    })).toEqual({
      planId: id,
      endDate: '2027-04-30',
      selection: { kind: 'filter', filter: { q: 'Amina', siteId: id, status: 'active', coverage: 'none' } },
    });
    expect(coveragePreviewInput({
      planId: id,
      endDate: '2027-04-30',
      selection: { filter: { q: '   ', status: 'inactive' } },
    })).toMatchObject({ selection: { kind: 'filter', filter: { status: 'inactive' } } });
    expect(coveragePreviewInput({
      planId: id,
      endDate: '2027-04-30',
      selection: { filter: {} },
    })).toEqual({ planId: id, endDate: '2027-04-30', selection: { kind: 'filter', filter: {} } });
    expect(coveragePreviewInput({
      planId: id,
      endDate: '2027-04-30',
      selection: { memberIds: ids },
    })).toEqual({ planId: id, endDate: '2027-04-30', selection: { kind: 'ids', memberIds: ids } });
    expect(coverageAssignInput({ planId: id, endDate: '2027-04-30', memberIds: [id] })).toEqual({
      planId: id,
      endDate: '2027-04-30',
      memberIds: [id],
    });
    for (const body of [
      null,
      [],
      {},
      { planId: id, endDate: '2027-04-30' },
      { planId: id, endDate: '2027-04-30', selection: { memberIds: [id] }, extra: true },
      { planId: 'x', endDate: '2027-04-30', selection: { memberIds: [id] } },
      { planId: id, endDate: '2026-02-30', selection: { memberIds: [id] } },
      { planId: id, endDate: '0000-01-01', selection: { memberIds: [id] } },
      { planId: id, endDate: '2027-04-30', selection: {} },
      { planId: id, endDate: '2027-04-30', selection: { memberIds: [id], filter: {} } },
      { planId: id, endDate: '2027-04-30', selection: { memberIds: [] } },
      { planId: id, endDate: '2027-04-30', selection: { memberIds: 'x' } },
      { planId: id, endDate: '2027-04-30', selection: { memberIds: ['x'] } },
      { planId: id, endDate: '2027-04-30', selection: { memberIds: [id, id.toUpperCase()] } },
      { planId: id, endDate: '2027-04-30', selection: { memberIds: [...ids, ids[0]] } },
      { planId: id, endDate: '2027-04-30', selection: { filter: [] } },
      { planId: id, endDate: '2027-04-30', selection: { filter: { unknown: 'x' } } },
      { planId: id, endDate: '2027-04-30', selection: { filter: { status: 'archived' } } },
      { planId: id, endDate: '2027-04-30', selection: { filter: { coverage: 'all' } } },
      { planId: id, endDate: '2027-04-30', selection: { filter: { q: 'A' } } },
      { planId: id, endDate: '2027-04-30', selection: { filter: { q: ' A ' } } },
      { planId: id, endDate: '2027-04-30', selection: { filter: { q: 'a'.repeat(101) } } },
      { planId: id, endDate: '2027-04-30', selection: { filter: { siteId: 'x' } } },
    ]) {
      expect(() => coveragePreviewInput(body)).toThrow();
    }
    for (const body of [
      {},
      { planId: id, endDate: '2027-04-30', memberIds: [] },
      { planId: id, endDate: '2027-04-30', memberIds: [id, id] },
      { planId: id, endDate: '2027-04-30', memberIds: [id], selection: {} },
      { planId: id, endDate: '2027-04-30', memberIds: [id], filter: {} },
      { planId: id, endDate: 'not-a-date', memberIds: [id] },
    ]) {
      expect(() => coverageAssignInput(body)).toThrow();
    }
  });
  it('allows only an explicit membership relations include', () => {
    expect(membershipQuery({ include: 'relations' })).toEqual({ limit: 25, offset: 0, include: 'relations' });
    expect(membershipQuery({})).not.toHaveProperty('include');
    for (const include of ['', 'all', 'Relations', ['relations']]) {
      expect(() => membershipQuery({ include })).toThrow();
    }
    expect(() => membershipQuery(new URLSearchParams('include=relations&include=relations'))).toThrow();
    expect(() => createMembership({ siteId: id, memberId: id, planId: id, startDate: '2026-01-01', endDate: '2026-02-01', include: 'relations' })).toThrow();
  });
  it('allows only the relations include on a membership detail read', () => {
    expect(membershipDetailQuery({})).toEqual({});
    expect(membershipDetailQuery({ include: 'relations' })).toEqual({ include: 'relations' });
    for (const include of ['', 'all', 'Relations', ['relations']]) {
      expect(() => membershipDetailQuery({ include })).toThrow();
    }
    expect(() => membershipDetailQuery(new URLSearchParams('include=relations&include=relations'))).toThrow();
    expect(() => membershipDetailQuery({ limit: '1' })).toThrow();
  });
  it('keeps stored and effective status filters independent and read-only', () => {
    expect(membershipQuery({ status: 'active', effectiveStatus: 'expired' })).toMatchObject({ status: 'active', effectiveStatus: 'expired' });
    expect(membershipQuery({ effectiveStatus: 'scheduled' })).toMatchObject({ effectiveStatus: 'scheduled' });
    expect(() => membershipQuery({ effectiveStatus: 'paid' })).toThrow();
    expect(() => membershipQuery(new URLSearchParams('effectiveStatus=active&effectiveStatus=expired'))).toThrow();
    expect(() => patchMembership({ validity: { status: 'active' } })).toThrow();
    expect(() => patchMembership({ status: 'scheduled' })).toThrow();
  });
});

describe('displayed member numbers', () => {
  it.each([
    ['GT-000010', 10n],
    ['gt-000010', 10n],
    ['GT-1000000', 1000000n],
    ['GT-9223372036854775807', 9223372036854775807n],
  ])('accepts %s exactly', (input, expected) => {
    expect(displayedMemberNumber(input)).toBe(expected);
  });
  it.each(['GT-000000', 'GT-0000010', 'GT-10', 'GT-9223372036854775808', 'GT-000010%', 'GT-'])(
    'rejects a noncanonical or invalid number %s', (input) => {
      expect(displayedMemberNumber(input)).toBeUndefined();
    },
  );
});

describe('short member code search', () => {
  it.each([
    ['100', 100],
    ['124', 124],
    ['1099', 1099],
    ['999999999', 999999999],
  ])('reads %s as a code', (term, code) => {
    expect(memberCodeTerm(term)).toBe(code);
  });
  it.each(['', '12', '099', '0124', '1000000000', '12a', '124%', '+124', '12 4', '-124', 'GT-000124'])(
    'does not read %j as a code', (term) => {
      expect(memberCodeTerm(term)).toBeUndefined();
    },
  );
});

describe('phone last digits search', () => {
  it.each([
    ['5678', '5678'],
    ['56 78', '5678'],
    ['56\u00a078', '5678'],
    ['56\u202f78', '5678'],
    ['0612345678', '0612345678'],
    ['06.12-34 (56) 78', '0612345678'],
    ['00212612345678', '00212612345678'],
    ['123456789012345', '123456789012345'],
  ])('reads %j as %s', (term, digits) => {
    expect(phoneLastDigits(term)).toBe(digits);
  });
  it.each(['678', '1234567890123456', 'Amina', 'Amina 5678', '+5678', '+212612345678', '%5678', '56_78', '5678%', 'GT-005678'])(
    'does not read %j as last digits', (term) => {
      expect(phoneLastDigits(term)).toBeUndefined();
    },
  );
});

describe('bounded q search contract', () => {
  const term = 'a'.repeat(100);
  it.each([memberQuery, planQuery])(
    'trims and preserves a normal search term',
    (build) => {
      expect(build({ q: '  Synthetic  ' })).toMatchObject({ q: 'Synthetic' });
      expect(build({ q: term })).toMatchObject({ q: term });
    },
  );
  it.each([memberQuery, planQuery])(
    'treats blank and whitespace-only as no search and omits the key',
    (build) => {
      expect(build({ q: '' })).toEqual({ limit: 25, offset: 0 });
      expect(build({ q: '   ' })).toEqual({ limit: 25, offset: 0 });
      expect(build({ q: '\t\n ' })).toEqual({ limit: 25, offset: 0 });
      expect(Object.hasOwn(build({ q: '' }), 'q')).toBe(false);
    },
  );
  it.each([memberQuery, planQuery])(
    'rejects a term longer than 100 characters after trim',
    (build) => {
      expect(() => build({ q: 'a'.repeat(101) })).toThrow();
      expect(() => build({ q: `  ${'a'.repeat(101)}  ` })).toThrow();
      // Trimming happens before the bound, so padded input is still accepted.
      expect(build({ q: `  ${term}  ` })).toMatchObject({ q: term });
    },
  );
  it.each([memberQuery, planQuery])('rejects repeated q', (build) => {
    expect(() => build(new URLSearchParams('q=a&q=b'))).toThrow();
    expect(() =>
      build(rawCustomerQuery('/resource?q=Synthetic&q=Synthetic')),
    ).toThrow();
  });
  it.each([memberQuery, planQuery])('rejects a non-string q', (build) => {
    for (const value of [5, true, ['a'], { nested: 'a' }, null]) {
      expect(() => build({ q: value })).toThrow();
    }
  });
  it.each([memberQuery, planQuery])('rejects unknown query keys', (build) => {
    expect(() => build({ search: 'a' })).toThrow();
    expect(() => build({ query: 'a' })).toThrow();
  });
  it('keeps q alongside the documented member and plan filters', () => {
    expect(
      memberQuery({ q: 'Synthetic', siteId: id, status: 'active' }),
    ).toEqual({
      limit: 25,
      offset: 0,
      q: 'Synthetic',
      siteId: id,
      status: 'active',
    });
    expect(planQuery({ q: 'Monthly', isActive: 'true' })).toEqual({
      limit: 25,
      offset: 0,
      q: 'Monthly',
      isActive: true,
    });
  });
});

describe('membership list query allowlist', () => {
  it('accepts exactly limit, offset, siteId, memberId and status', () => {
    expect(
      membershipQuery({
        limit: '10',
        offset: '5',
        siteId: id,
        memberId: id,
        status: 'cancelled',
      }),
    ).toEqual({
      limit: 10,
      offset: 5,
      siteId: id,
      memberId: id,
      status: 'cancelled',
    });
  });
  it('rejects planId because it is not an approved membership list filter', () => {
    expect(() => membershipQuery({ planId: id })).toThrow();
    expect(() =>
      membershipQuery(rawCustomerQuery(`/memberships?planId=${id}`)),
    ).toThrow();
    expect(() => membershipQuery({ planId: 'not-a-uuid' })).toThrow();
  });
  it('rejects q because membership search is not part of GYM-43', () => {
    expect(() => membershipQuery({ q: 'a' })).toThrow();
  });
  it('keeps planId valid in the resource, create and patch contracts', () => {
    expect(
      createMembership({
        siteId: id,
        memberId: id,
        planId: id,
        startDate: '2026-01-01',
        endDate: '2026-01-31',
      }).planId,
    ).toBe(id);
    expect(patchMembership({ planId: id })).toEqual({ planId: id });
  });
});

describe('member contact rejection codes', () => {
  it.each([
    ['phone', '06123', 'INVALID_MEMBER_PHONE'],
    ['email', 'private@localserver', 'INVALID_MEMBER_EMAIL'],
  ])('rejects invalid %s without echoing the submitted value', (field, value, code) => {
    for (const validate of [
      () => createMember({ siteId: id, firstName: 'Synthetic', lastName: 'Member', [field]: value }),
      () => patchMember({ [field]: value }),
    ]) {
      try {
        validate();
        expect.fail('Expected invalid contact rejection');
      } catch (error) {
        expect(error).toBeInstanceOf(CustomerDomainError);
        if (!(error instanceof CustomerDomainError)) throw error;
        expect(error.getStatus()).toBe(400);
        expect(error.getResponse()).toMatchObject({ code });
        expect(JSON.stringify(error.getResponse())).not.toContain(value);
      }
    }
  });
});

describe('member fullName validation', () => {
  const siteId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  it('accepts a single-word, multi-word, and Arabic fullName without splitting', () => {
    expect(createMember({ siteId, fullName: '  Hamza  ' })).toMatchObject({
      fullName: 'Hamza',
      firstName: null,
      lastName: null,
    });
    expect(createMember({ siteId, fullName: 'Fatima Zahra El Alami' })).toMatchObject({
      fullName: 'Fatima Zahra El Alami',
      firstName: null,
      lastName: null,
    });
    expect(createMember({ siteId, fullName: 'محمد العلوي' })).toMatchObject({
      fullName: 'محمد العلوي',
      firstName: null,
      lastName: null,
    });
  });

  it('still accepts legacy firstName + lastName payloads and derives fullName', () => {
    expect(createMember({ siteId, firstName: 'Amine', lastName: 'Benali' })).toMatchObject({
      fullName: 'Amine Benali',
      firstName: 'Amine',
      lastName: 'Benali',
    });
  });

  it('refuses empty, whitespace-only, over-limit, or partial name payloads', () => {
    expect(() => createMember({ siteId, fullName: '' })).toThrow();
    expect(() => createMember({ siteId, fullName: '   ' })).toThrow();
    expect(() => createMember({ siteId, fullName: 'a'.repeat(201) })).toThrow();
    expect(() => createMember({ siteId })).toThrow();
    expect(() => createMember({ siteId, firstName: 'Amine' })).toThrow();
    expect(() => patchMember({ fullName: '   ' })).toThrow();
  });
});
