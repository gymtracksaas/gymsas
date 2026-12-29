import { eq } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { describe, expect, it } from 'vitest';
import { customers } from '../database/schema/customers.schema.js';
import { memberPageQuery, memberSearch, showsFirstPageOnly } from './member-search.js';

const org = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const anchorId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const byDate = 'order by "app"."customers"."created_at" desc, "app"."customers"."id" desc';
const dialect = new PgDialect();
const inGym = eq(customers.organizationId, org);

function match(term: string) {
  return dialect.sqlToQuery(memberSearch(term).match);
}

function page(query: { q?: string; afterId?: string; offset?: number }) {
  const built = memberPageQuery(drizzle.mock(), [inGym], { limit: 25, offset: 0, ...query }).toSQL();
  return { ...built, filter: built.sql.slice(built.sql.indexOf(' where ') + 1) };
}

describe('memberSearch', () => {
  it('compares names by their search forms and never with LIKE', () => {
    const { sql, params } = match('Youssef Alami');
    expect(sql).toBe(
      "(strpos(customers.search_words, (SELECT E'\\n' || NULLIF(private.search_words($1), ''))) > 0" +
        " OR strpos(customers.search_key, (SELECT E'\\n' || form FROM private.search_key(private.search_words($2)) AS form WHERE length(form) > 1)) > 0)",
    );
    expect(sql).not.toMatch(/first_name|last_name/);
    expect(params).toEqual(['Youssef Alami', 'Youssef Alami']);
  });

  it.each(['%', '_', '!', '\\', "' OR true --"])('binds %s as a plain name term', (term) => {
    const { sql, params } = match(term);
    expect(params.at(-1)).toBe(term);
    expect(sql).not.toContain('OR true');
  });

  it('escapes the wildcards of the phone prefix', () => {
    expect(match('%').params[0]).toBe('!%%');
    expect(match('_').params[0]).toBe('!_%');
  });

  it.each(['+212', '06 12', '%', '-'])('compares the phone for %s, which has no letter', (term) => {
    expect(match(term).sql).toContain('"phone" ILIKE');
  });

  it.each(['Alami', 'محمد', 'é', 'Caisse12'])('never compares the phone for %s, because no phone has a letter', (term) => {
    expect(match(term).sql).not.toContain('"phone"');
  });

  it('uses only the number for a displayed member number', () => {
    const { sql, params } = match('GT-000123');
    expect(sql).toBe('"app"."customers"."member_number" = $1');
    expect(params.map(String)).toEqual(['123']);
    expect(memberSearch('GT-000123').rank).toBeUndefined();
  });

  it('keeps the full phone, last digits and short code', () => {
    expect(match('0612345678').params).toEqual([
      '0612345678%', '+212612345678', '%0612345678', '0612345678',
    ]);
    const code = match('1240');
    expect(code.sql).toContain('"app"."customers"."phone" LIKE $2');
    expect(code.sql).toContain('"app"."customers"."member_code" = $3');
    expect(code.params).toEqual(['1240%', '%1240', 1240, '1240']);
  });

  it('gives rank 0 to everything except a match by key only', () => {
    const { rank } = memberSearch('Mohammed');
    const { sql, params } = dialect.sqlToQuery(rank!);
    expect(sql).toMatch(/^CASE WHEN .+ THEN 0 ELSE 1 END$/);
    expect(sql).toContain('customers.search_words');
    expect(sql).not.toContain('search_key');
    expect(params).toEqual(['Mohammed']);
  });
});

describe('memberPageQuery', () => {
  it('keeps the list without a term unchanged', () => {
    const { filter, params } = page({ offset: 50 });
    expect(filter).toBe(`where "app"."customers"."organization_id" = $1 ${byDate} limit $2 offset $3`);
    expect(params).toEqual([org, 26, 50]);
  });

  it('keeps the anchor without a term unchanged', () => {
    const { filter, params } = page({ afterId: anchorId });
    expect(filter).toContain('("app"."customers"."created_at", "app"."customers"."id") < (((select "created_at"');
    expect(filter).toContain(byDate);
    expect(filter).not.toMatch(/search_|CASE/);
    expect(params.filter((value) => value === anchorId)).toHaveLength(2);
  });

  it('orders by rank, then by date and id', () => {
    const { filter } = page({ q: 'Mohammed' });
    expect(filter).toMatch(/ order by CASE WHEN .+ THEN 0 ELSE 1 END, "app"\."customers"\."created_at" desc, "app"\."customers"\."id" desc limit /);
  });

  it('continues after the rank, date and id of a matching anchor', () => {
    const { filter, params } = page({ q: 'Mohammed', afterId: anchorId, offset: 25 });
    expect(filter).toMatch(/\(-\(CASE WHEN .+? THEN 0 ELSE 1 END\), "app"\."customers"\."created_at", "app"\."customers"\."id"\) < \(select -\(CASE WHEN .+? THEN 0 ELSE 1 END\), "created_at", "id" from "app"\."customers" where /);
    expect(params.filter((value) => value === org)).toHaveLength(2);
    expect(params.filter((value) => value === anchorId)).toHaveLength(1);
    expect(params.at(-1)).not.toBe(25);
  });

  it.each(['GT-000123', 'y', '%', '1240', '06 12 34 56 78'])('keeps the order by date, without a rank or a key, for %s', (q) => {
    const { filter } = page({ q });
    expect(filter).toContain(byDate);
    expect(filter).not.toMatch(/CASE|search_key/);
  });

  it.each([
    ['1234', /order by CASE WHEN "app"\."customers"\."member_code" = \$\d+ THEN 0 .+ THEN 3 .+ ELSE 5 END, /],
    ['0612345678', /order by CASE WHEN false THEN 0 WHEN "app"\."customers"\."phone" = \$\d+ THEN 2 .+ ELSE 5 END, /],
    ['Mohammed', /order by CASE WHEN false THEN 0 WHEN false THEN 2 WHEN false THEN 3 WHEN strpos\(customers\.search_words/],
    ['GT-000123', /order by 1::integer, /],
  ])('orders the search panel for %s and selects the reason', (q, order) => {
    const { sql } = memberPageQuery(drizzle.mock(), [inGym], { q, limit: 10, offset: 0 }, { forPanel: true }).toSQL();
    expect(sql).toMatch(order);
    expect(sql.slice(0, sql.indexOf(' from "app"'))).toMatch(/'(?:code|name)'(?:::text| END)/);
  });

  it.each([{}, { q: 'Alami' }])('never selects the search columns for %o', (query) => {
    const { sql } = page(query);
    expect(sql.slice(0, sql.indexOf(' from '))).not.toContain('search_');
  });
});

describe('showsFirstPageOnly', () => {
  it.each(['a', 'é', 'e\u0301', 'م', '%', '7'])('is true for %s', (term) => {
    expect(showsFirstPageOnly(term)).toBe(true);
  });

  it.each([undefined, 'al', 'مح', '12'])('is false for %s', (term) => {
    expect(showsFirstPageOnly(term)).toBe(false);
  });
});
