import { describe, expect, it } from 'vitest';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import {
  classifyCustomerDatabaseError,
  translateCustomerDatabaseError,
} from '../customer-domain/errors/database-errors.js';
import { memberLimitThresholdLevel } from './member-limit.js';

describe('memberLimitThresholdLevel', () => {
  it('returns null when plan has no limit or invalid values', () => {
    expect(memberLimitThresholdLevel(100, null)).toBeNull();
    expect(memberLimitThresholdLevel(100, 0)).toBeNull();
    expect(memberLimitThresholdLevel(-1, 100)).toBeNull();
  });

  it('returns null below 80 percent', () => {
    expect(memberLimitThresholdLevel(0, 300)).toBeNull();
    expect(memberLimitThresholdLevel(239, 300)).toBeNull();
  });

  it('returns 80 at and above 80 percent up to below 90 percent', () => {
    expect(memberLimitThresholdLevel(240, 300)).toBe(80);
    expect(memberLimitThresholdLevel(269, 300)).toBe(80);
  });

  it('returns 90 at and above 90 percent up to below 100 percent (AC9: jumping 200 -> 290 emits only 90)', () => {
    expect(memberLimitThresholdLevel(270, 300)).toBe(90);
    expect(memberLimitThresholdLevel(290, 300)).toBe(90);
    expect(memberLimitThresholdLevel(299, 300)).toBe(90);
  });

  it('returns 100 at or above 100 percent (including reduced plan over-limit)', () => {
    expect(memberLimitThresholdLevel(300, 300)).toBe(100);
    expect(memberLimitThresholdLevel(250, 200)).toBe(100);
  });

  it('uses exact integer arithmetic without floating-point drift on small limits', () => {
    expect(memberLimitThresholdLevel(7, 10)).toBeNull();
    expect(memberLimitThresholdLevel(8, 10)).toBe(80);
    expect(memberLimitThresholdLevel(9, 10)).toBe(90);
    expect(memberLimitThresholdLevel(10, 10)).toBe(100);
  });
});

describe('GT001 member limit database error translation', () => {
  it('classifies SQLSTATE GT001 as member-limit without inspecting error text', () => {
    expect(classifyCustomerDatabaseError({ code: 'GT001' })).toBe('member-limit');
    expect(classifyCustomerDatabaseError({ cause: { code: 'GT001' } })).toBe('member-limit');
  });

  it('translates SQLSTATE GT001 to 409 MEMBER_LIMIT_REACHED with static message', () => {
    const err = translateCustomerDatabaseError({ cause: { code: 'GT001', message: 'secret internal detail' } });
    expect(err).toBeInstanceOf(CustomerDomainError);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toEqual({
      statusCode: 409,
      error: 'Conflict',
      code: 'MEMBER_LIMIT_REACHED',
      message: 'Member limit reached',
    });
  });
});
