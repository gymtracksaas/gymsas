import { describe, expect, it } from 'vitest';
import { parseFee } from './fee.js';

const fee = { name: 'Carte', priceMinor: '2000', required: true, repeatable: false, active: true };
describe('fee settings input', () => {
  it('normalizes the name and preserves positive integer MAD minor units', () => {
    expect(parseFee({ ...fee, name: '  Carte  ' })).toEqual(fee);
    expect(parseFee({ ...fee, required: false, repeatable: true, active: false })).toMatchObject({ required: false, repeatable: true, active: false });
  });
  it.each(['0', '-1', '20.00', '001', '1000000000000', 2000, null])('rejects invalid price %s', priceMinor => {
    expect(() => parseFee({ ...fee, priceMinor })).toThrow();
  });
  it.each([{ name: '' }, { name: ' ' }, { name: 'x'.repeat(101) }, { required: 'true' }, { repeatable: 0 }, { active: null }, { organizationId: 'other' }])(
    'refuses malformed or unsafe settings %j', value => expect(() => parseFee({ ...fee, ...value })).toThrow(),
  );
});
