import { describe, expect, it } from 'vitest';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { parseSetupChecklistUpdate } from './setup-checklist.validation.js';

describe('parseSetupChecklistUpdate', () => {
  it.each([
    { action: 'hide' },
    { action: 'reopen' },
    { action: 'skip', step: 'staff' },
    { action: 'unskip', step: 'staff' },
    { action: 'skip', step: 'offers' },
    { action: 'unskip', step: 'offers' },
    { action: 'skip', step: 'insurance' },
    { action: 'skip', step: 'fees' },
    { action: 'unskip', step: 'fees' },
    { action: 'unskip', step: 'insurance' },
    { action: 'skip', step: 'schedule' },
    { action: 'unskip', step: 'schedule' },
  ])('accepts %j', (body) => {
    expect(parseSetupChecklistUpdate(body)).toEqual(body);
  });

  it.each([
    null,
    [],
    'hide',
    {},
    { action: 'delete' },
    { action: 'hide', step: 'staff' },
    { action: 'reopen', extra: true },
    { action: 'skip' },
    { action: 'skip', step: 'payment' },
    { action: 'unskip', step: 'gym' },
    { action: 'skip', step: 'staff', extra: true },
  ])('refuses %j with VALIDATION_ERROR', (body) => {
    expect(() => parseSetupChecklistUpdate(body)).toThrow(CustomerDomainError);
  });
});
