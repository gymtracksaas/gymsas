import { describe, expect, it } from 'vitest';
import { feeChoices, feeConfirmation, parseFeeSelection, selectFees, type FeeCandidate } from './fee-collection.js';

const id = '00000000-0000-4000-8000-000000000001';
const second = '00000000-0000-4000-8000-000000000002';
const fee: FeeCandidate = { id, name: 'Inscription', priceMinor: '5000', required: true, repeatable: false, paid: false, cancelled: false };
const repeatable: FeeCandidate = { ...fee, id: second, name: 'Casier', priceMinor: '3000', repeatable: true };
describe('fee collection decisions', () => {
  it('requires new member extras, excludes paid once, offers renewal/import/debt fees', () => {
    expect(feeChoices([fee, repeatable], true, 'membership').map(f => f.required)).toEqual([true, true]);
    expect(feeChoices([{ ...fee, paid: true }, repeatable], false, 'membership').map(f => f.id)).toEqual([second]);
    expect(feeChoices([fee, repeatable], false, 'membership').map(f => f.required)).toEqual([false, false]);
    expect(feeChoices([{ ...fee, cancelled: true }], false, 'membership')[0]?.required).toBe(true);
    for (const mode of ['debt', 'standalone'] as const) {
      expect(feeChoices([{ ...fee, cancelled: true }, repeatable], true, mode).map(f => f.required)).toEqual([false, false]);
    }
  });
  it('validates quantities and exact selected totals, cannot remove required or invent fees', () => {
    const choices = feeChoices([fee, repeatable], true, 'membership');
    const confirmation = feeConfirmation(choices, { memberId: null, siteId: id });
    const selection = [{ id, quantity: 1 }, { id: second, quantity: 2 }];
    expect(selectFees(confirmation, { feeSelections: selection, feeVersion: confirmation.version, feeAmountMinor: '11000' })).toMatchObject({
      lines: [{ id, amountMinor: '5000' }, { id: second, amountMinor: '6000', quantity: 2 }], totalMinor: '11000',
    });
    for (const altered of [[], [{ id, quantity: 2 }, selection[1]!], [{ id, quantity: 1 }]]) {
      expect(selectFees(confirmation, { feeSelections: altered, feeVersion: confirmation.version, feeAmountMinor: '11000' })).toEqual({ changed: confirmation });
    }
    expect(selectFees(confirmation, { feeSelections: selection, feeVersion: confirmation.version, feeAmountMinor: '10999' })).toEqual({ changed: confirmation });
    expect(selectFees(confirmation, {})).toEqual({ changed: confirmation });
    expect(selectFees(feeConfirmation(feeChoices([fee], false, 'membership'), {}), {})).toEqual({ lines: [], totalMinor: '0' });
    expect(selectFees(confirmation, { feeSelections: [] })).toEqual({ changed: confirmation });
  });
  it('rejects malformed, duplicate or oversized selections', () => {
    expect(parseFeeSelection({})).toEqual({});
    expect(parseFeeSelection({ feeSelections: [] })).toEqual({ feeSelections: [] });
    for (const bad of [null, [{ id, quantity: 0 }], [{ id, quantity: 1000 }], [{ id, quantity: 1 }, { id, quantity: 1 }], [{ id, quantity: 1, priceMinor: '1' }]]) {
      expect(() => parseFeeSelection({ feeSelections: bad })).toThrow();
    }
  });
});
