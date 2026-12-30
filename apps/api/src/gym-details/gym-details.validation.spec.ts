import { describe, expect, it } from 'vitest';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { parseGymDetailsUpdate, parseInsuranceSettings } from './gym-details.validation.js';

describe('parseGymDetailsUpdate', () => {
  it.each([
    ['0612345678', '+212612345678'],
    ['06 12 34 56 78', '+212612345678'],
    ['06-12-34-56-78', '+212612345678'],
    ['06.12.34.56.78', '+212612345678'],
    ['0712345678', '+212712345678'],
    ['0522123456', '+212522123456'],
    ['+212 6 12 34 56 78', '+212612345678'],
    ['+212 (0)6 12 34 56 78', '+212612345678'],
    ['00212 6 12 34 56 78', '+212612345678'],
    ['212612345678', '+212612345678'],
  ])('normalizes Moroccan phone %s to %s', (rawPhone, expected) => {
    const parsed = parseGymDetailsUpdate({
      name: '  Atlas   Gym  ',
      phone: rawPhone,
      address: '  14 bd Zerktouni\r\nCasablanca  ',
    });
    expect(parsed).toEqual({
      name: 'Atlas Gym',
      phone: expected,
      address: '14 bd Zerktouni\nCasablanca',
    });
  });

  it('preserves omitted optional fields on partial PATCH', () => {
    expect(parseGymDetailsUpdate({ name: 'Atlas Gym' })).toEqual({ name: 'Atlas Gym' });
  });

  it('clears optional phone and address when blank or null', () => {
    expect(parseGymDetailsUpdate({ name: 'Atlas Gym', phone: '   ', address: '' })).toEqual({
      name: 'Atlas Gym',
      phone: null,
      address: null,
    });
    expect(parseGymDetailsUpdate({ name: 'Atlas Gym', phone: null, address: null })).toEqual({
      name: 'Atlas Gym',
      phone: null,
      address: null,
    });
  });

  it.each([
    null,
    [],
    {},
    { name: 'A' },
    { name: 'x'.repeat(151) },
    { name: 'Atlas Gym', phone: '12345' },
    { name: 'Atlas Gym', phone: 'abc' },
    { name: 'Atlas Gym', address: 'x'.repeat(301) },
    { name: 'Atlas Gym', slug: 'hacked' },
    { name: 'Atlas Gym', email: 'hacked@example.com' },
    { name: 'Atlas Gym', status: 'suspended' },
    { name: 'Atlas\u0000Gym' },
  ])('rejects invalid payload %p', (payload) => {
    expect(() => parseGymDetailsUpdate(payload)).toThrow(CustomerDomainError);
  });
});


describe('insurance settings', () => {
  const settings = { enabled: true, kind: 'yearly', priceMinor: '10000', required: true };
  it('accepts exact minor units and all supported coverage types', () => {
    for (const kind of ['once', 'yearly', 'calendar']) expect(parseInsuranceSettings({ ...settings, kind })).toEqual({ ...settings, kind });
    expect(parseInsuranceSettings({ ...settings, enabled: false, priceMinor: null })).toEqual({ ...settings, enabled: false, priceMinor: null });
  });
  it.each(['0', '-100', '1.5', 100, null, '1000000000000'])('refuses invalid enabled insurance price %p', (priceMinor) => {
    expect(() => parseInsuranceSettings({ ...settings, priceMinor })).toThrow(CustomerDomainError);
  });
  it('rejects unknown fields and coverage types', () => {
    expect(() => parseInsuranceSettings({ ...settings, organizationId: 'other' })).toThrow(CustomerDomainError);
    expect(() => parseInsuranceSettings({ ...settings, kind: 'monthly' })).toThrow(CustomerDomainError);
  });
});
