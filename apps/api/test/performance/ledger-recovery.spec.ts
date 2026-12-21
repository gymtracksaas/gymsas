import { describe, expect, it } from 'vitest';

import { isLedgerActivityQuery } from './ledger-benchmark.js';

describe('ledger recovery activity matching', () => {
  it('recognizes the ledger page query and payment table references', () => {
    expect(isLedgerActivityQuery('WITH page AS MATERIALIZED (SELECT 1) SELECT * FROM "ledger_page"')).toBe(true);
    expect(isLedgerActivityQuery('select p.id from app.payments p where p.organization_id = $1')).toBe(true);
    expect(isLedgerActivityQuery('WITH page AS MATERIALIZED (SELECT 1) SELECT * FROM page')).toBe(false);
    expect(isLedgerActivityQuery('SELECT 1')).toBe(false);
  });
});
