import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException, type ArgumentsHost } from '@nestjs/common';
import {
  CustomerDomainError,
  customerErrorDefinitions,
} from './customer-domain.error.js';
import {
  CustomerDomainExceptionFilter,
  setCustomerCacheControl,
} from './customer-domain.filter.js';
import { translateCustomerDatabaseError } from './database-errors.js';

describe('safe domain errors and cache', () => {
  it.each(Object.keys(customerErrorDefinitions))(
    'has standard shape for %s',
    (code) => {
      const key = Object.keys(customerErrorDefinitions).find(
        (entry): entry is keyof typeof customerErrorDefinitions =>
          entry === code,
      );
      if (key === undefined) throw new Error('Missing test definition');
      const error = new CustomerDomainError(key);
      expect(error.getResponse()).toEqual({
        statusCode: customerErrorDefinitions[key][0],
        error: customerErrorDefinitions[key][1],
        code,
        message: customerErrorDefinitions[key][2],
      });
    },
  );
  it.each([
    ['23505', 'BUSINESS_CONFLICT'],
    ['23503', 'BUSINESS_CONFLICT'],
    ['42501', 'FORBIDDEN'],
    ['08006', 'SERVICE_UNAVAILABLE'],
    ['EMAXCONNSESSION', 'SERVICE_UNAVAILABLE'],
    ['unknown', 'INTERNAL_ERROR'],
  ])('translates %s without exposing diagnostics', (code, expected) => {
    const result = translateCustomerDatabaseError({
      cause: { code, message: 'secret SQL constraint credentials' },
    }).getResponse();
    expect(result).toMatchObject({ code: expected });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
  it('handles cyclic causes and preserves domain errors', () => {
    const cyclic: { cause?: unknown } = {};
    cyclic.cause = cyclic;
    expect(translateCustomerDatabaseError(cyclic).getStatus()).toBe(500);
    const error = new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
    expect(translateCustomerDatabaseError(error)).toBe(error);
  });
  it.each([
    new UnauthorizedException('private detail'),
    new Error('secret SQL'),
    new CustomerDomainError('FORBIDDEN'),
  ])('sets no-store on every error', (error) => {
    const response = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as unknown as ArgumentsHost;
    new CustomerDomainExceptionFilter().catch(error, host);
    expect(response.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(JSON.stringify(response.json.mock.calls)).not.toMatch(
      /private detail|secret SQL/,
    );
  });
  it('provides success cache helper', () => {
    const response = { setHeader: vi.fn() };
    setCustomerCacheControl(response);
    expect(response.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
  });
});
