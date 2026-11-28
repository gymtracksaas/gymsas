import { describe, expect, it } from 'vitest';

import { cashPin } from './cash-code.js';

describe('cash PIN validation', () => {
  it.each(['1234', '0000', '9999'])('accepts the 4-digit PIN %s', (pin) => {
    expect(cashPin(pin)).toBe(pin);
  });

  it.each([
    '12345',
    '123456',
    '12',
    'abcd',
    '12 4',
    '',
    1234,
    null,
    undefined,
  ])('rejects %s', (value) => {
    expect(() => cashPin(value)).toThrow();
  });
});
