import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { historyQuery } from './gym-history.query.js';
import { historyPageSql } from './gym-history.service.js';

const uuid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

describe('gym history query', () => {
  it('defaults to 25 lines without filters', () => {
    expect(historyQuery('/history')).toEqual({ limit: 25 });
  });

  it('reads every filter', () => {
    expect(historyQuery(
      `/history?limit=50&siteId=${uuid}&actorAuthUserId=${uuid}&category=payment&from=2026-12-01&to=2026-12-01&member=124&afterId=${uuid}`,
    )).toEqual({
      limit: 50, siteId: uuid, actorAuthUserId: uuid, category: 'payment',
      from: '2026-12-01', to: '2026-12-01', member: { code: 124 }, afterId: uuid,
    });
    expect(historyQuery('/history?member=gt-000255')).toEqual({ limit: 25, member: { number: 255n } });
  });

  it.each([
    'limit=0', 'limit=51', 'limit=abc', 'offset=0', 'siteId=x', `siteId=${uuid}&siteId=${uuid}`,
    'actorAuthUserId=', 'category=credential', 'from=2026-02-30', 'to=yesterday',
    'from=2026-12-02&to=2026-12-01', `afterId=${uuid}&beforeId=${uuid}`,
    'member=', 'member=99', 'member=012', 'member=GT-255', 'member=GT-0000255', 'member=Karim',
  ])('refuses %s', (query) => {
    expect(() => historyQuery(`/history?${query}`)).toThrow('Invalid request');
  });

  it.each(['member=124', 'member=GT-000255', 'member=124&siteId=' + uuid + '&afterId=' + uuid])(
    'compares the member of %s with one scalar subquery so the member index stays usable',
    (query) => {
      const { sql } = new PgDialect().sqlToQuery(historyPageSql(uuid, historyQuery(`/history?${query}`)));
      expect(sql).toMatch(/event\.member_id = \(\s*SELECT /);
      expect(sql).not.toMatch(/event\.member_id = COALESCE/);
    },
  );
});
