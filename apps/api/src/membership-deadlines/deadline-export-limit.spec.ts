import { describe, expect, it, vi } from 'vitest';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { boundedDeadlineExport, DEADLINE_EXPORT_MAX_ROWS, type DeadlineRow } from './membership-deadlines.service.js';

const row: DeadlineRow = {
  membershipId: 'membership', periodId: null, name: 'Name', firstName: 'Name', memberNumber: 'GT-000001', memberCode: '100',
  phone: null, site: 'Site', plan: null, planId: 'plan', date: '2026-12-03', paymentState: 'review', imported: false,
  memberId: 'member', siteId: 'site', amountMinor: null,
};

describe('deadline export row limit', () => {
  it.each([0, 59_999, 60_000, 60_001])('bounds the SQL query and handles %i rows', async (count) => {
    let remaining = count;
    const fetchBatch = vi.fn(async () => {
      const size = Math.min(remaining, 2000);
      remaining -= size;
      return Array<DeadlineRow>(size).fill(row);
    });
    const result = boundedDeadlineExport(fetchBatch, 'upcoming');
    if (count <= DEADLINE_EXPORT_MAX_ROWS) {
      const csv = Buffer.concat(await result).toString();
      expect(csv.split('\r\n')).toHaveLength(count + 2);
      expect(csv.split('Nom complet')).toHaveLength(2);
    } else {
      await expect(result).rejects.toMatchObject(new CustomerDomainError('DEADLINE_EXPORT_TOO_LARGE'));
    }
    expect(fetchBatch).toHaveBeenCalledTimes(Math.floor(count / 2000) + 1);
  });
});
