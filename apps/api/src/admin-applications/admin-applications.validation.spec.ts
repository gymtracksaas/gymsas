import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  adminApplicationId,
  adminApplicationPagination,
  adminApplicationStatusFilter,
  adminDecisionVersion,
  adminRejectBody,
} from './admin-applications.validation.js';

describe('adminApplicationId', () => {
  it('accepts a canonical uuid and normalizes its case', () => {
    expect(
      adminApplicationId('2b1f0f0a-1c2d-4e3f-8a9b-0c1d2e3f4a5b'),
    ).toBe('2b1f0f0a-1c2d-4e3f-8a9b-0c1d2e3f4a5b');
    expect(
      adminApplicationId('2B1F0F0A-1C2D-4E3F-8A9B-0C1D2E3F4A5B'),
    ).toBe('2b1f0f0a-1c2d-4e3f-8a9b-0c1d2e3f4a5b');
  });

  it.each([
    ['not-a-uuid'],
    ['2b1f0f0a1c2d4e3f8a9b0c1d2e3f4a5b'],
    [''],
    [42],
    [null],
    [undefined],
    [{ id: '2b1f0f0a-1c2d-4e3f-8a9b-0c1d2e3f4a5b' }],
  ])('rejects %s', (value) => {
    expect(() => adminApplicationId(value)).toThrow(BadRequestException);
  });
});

describe('adminApplicationStatusFilter', () => {
  it('defaults to the pending queue', () => {
    expect(adminApplicationStatusFilter(undefined)).toBe('pending');
  });

  it.each(['pending', 'rejected', 'approved', 'all'])('accepts %s', (value) => {
    expect(adminApplicationStatusFilter(value)).toBe(value);
  });

  it.each(['PENDING', 'archived', '', 'all ', 1, null, {}])(
    'rejects %s',
    (value) => {
      expect(() => adminApplicationStatusFilter(value)).toThrow(BadRequestException);
    },
  );
});

describe('adminApplicationPagination', () => {
  it('uses the repository default window', () => {
    expect(adminApplicationPagination({})).toEqual({ limit: 25, offset: 0 });
  });

  it('accepts a bounded window', () => {
    expect(
      adminApplicationPagination({ limit: '50', offset: '100' }),
    ).toEqual({ limit: 50, offset: 100 });
  });

  it.each([
    [{ limit: '0' }],
    [{ limit: '101' }],
    [{ limit: '1.5' }],
    [{ limit: '-1' }],
    [{ limit: '1e2' }],
    [{ limit: 'abc' }],
    [{ limit: ' 10' }],
    [{ limit: 10 }],
    [{ offset: '-1' }],
    [{ offset: '100001' }],
    [{ offset: '0.5' }],
    [{ offset: 'x' }],
  ])('rejects %s instead of clamping it', (query) => {
    expect(() => adminApplicationPagination(query)).toThrow(BadRequestException);
  });
});

describe('adminDecisionVersion', () => {
  it('accepts a nonnegative safe integer', () => {
    expect(adminDecisionVersion(0)).toBe(0);
    expect(adminDecisionVersion(7)).toBe(7);
  });

  it.each([
    [-1],
    [1.5],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    ['1'],
    [null],
    [undefined],
    [[1]],
    [{}],
    [Number.MAX_SAFE_INTEGER + 2],
  ])('rejects %s', (value) => {
    expect(() => adminDecisionVersion(value)).toThrow(BadRequestException);
  });
});

describe('adminRejectBody', () => {
  it('accepts the canonical decisionVersion field', () => {
    expect(adminRejectBody({ decisionVersion: 3 })).toEqual({ decisionVersion: 3 });
  });

  it('refuses a body without a decision version', () => {
    expect(() => adminRejectBody({})).toThrow(BadRequestException);
    expect(() => adminRejectBody(undefined)).toThrow(BadRequestException);
    expect(() => adminRejectBody(null)).toThrow(BadRequestException);
  });

  it('refuses a differently named version instead of ignoring it', () => {
    expect(() => adminRejectBody({ expectedDecisionVersion: 3 })).toThrow(
      BadRequestException,
    );
  });

  it('refuses contradictory values', () => {
    expect(() =>
      adminRejectBody({ decisionVersion: 3, expectedDecisionVersion: 4 }),
    ).toThrow(BadRequestException);
  });

  it('refuses an unknown field', () => {
    expect(() =>
      adminRejectBody({ decisionVersion: 3, status: 'rejected' }),
    ).toThrow(BadRequestException);
  });

  it('refuses a body that is not an object', () => {
    expect(() => adminRejectBody('3')).toThrow(BadRequestException);
    expect(() => adminRejectBody([3])).toThrow(BadRequestException);
  });
});
