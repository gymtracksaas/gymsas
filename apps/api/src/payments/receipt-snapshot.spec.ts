import { describe, expect, it } from 'vitest';
import { receiptMemberNames, receiptSnapshotFields, type ReceiptSnapshot } from './receipt-snapshot.js';

const snapshot: ReceiptSnapshot = {
  receiptNumber: '100', gymName: 'Salle ancienne', siteName: 'Centre ancien', memberName: 'Lina ancienne',
  memberCode: '123', collectorName: 'Collecteur ancien', planName: 'Formule ancienne',
  periodStart: '2026-12-01', periodEnd: '2026-12-31', namesCopiedOn: null,
  memberFirstName: 'Lina', memberLastName: 'ancienne', membershipFree: false,
};

describe('receipt snapshot fields', () => {
  it('returns the short number, captured names and dates, and never a fabricated snapshot for missing data', () => {
    expect(receiptSnapshotFields(snapshot)).toEqual({ receiptNumber: '100', gymName: 'Salle ancienne', collectorName: 'Collecteur ancien' });
    expect(receiptSnapshotFields({ ...snapshot, namesCopiedOn: '2026-12-30' })).toMatchObject({ namesCopiedOn: '2026-12-30' });
    expect(receiptSnapshotFields(null)).toEqual({});
  });

  it('uses the full name as first name when the member was saved with one name field', () => {
    expect(receiptMemberNames({ ...snapshot, memberFirstName: null, memberLastName: null }))
      .toEqual({ fullName: 'Lina ancienne', firstName: 'Lina ancienne', lastName: '' });
    expect(receiptMemberNames(snapshot)).toEqual({ fullName: 'Lina ancienne', firstName: 'Lina', lastName: 'ancienne' });
    expect(receiptMemberNames(null)).toEqual({});
  });
});
