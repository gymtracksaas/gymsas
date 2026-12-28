import { and, desc, eq, getTableColumns, or, sql, type SQL } from 'drizzle-orm';
import type { MemberQuery } from '../customer-domain/contracts/requests.js';
import { normalizePhone } from '../customer-domain/validation/phone.js';
import { displayedMemberNumber, literalPrefixPattern, memberCodeTerm, phoneLastDigits } from '../customer-domain/validation/query.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { customers } from '../database/schema/customers.schema.js';
import type { WithMembershipSummary } from './membership-summary.js';

type MembershipSummary = NonNullable<WithMembershipSummary['membershipSummary']>;
type MemberSearch = { match: SQL; rank?: SQL };
type MemberPage = Pick<MemberQuery, 'q' | 'afterId' | 'limit' | 'offset'>;

export function showsFirstPageOnly(term: string | undefined): boolean {
  return term !== undefined && [...term.normalize('NFC')].length === 1;
}

export function memberSearch(term: string): MemberSearch {
  const memberNumber = displayedMemberNumber(term);
  if (memberNumber !== undefined) return { match: eq(customers.memberNumber, memberNumber) };

  const phone = normalizePhone(term);
  const lastDigits = phoneLastDigits(term);
  const memberCode = memberCodeTerm(term);
  const hasLetter = /\p{L}/u.test(term);
  const wordsStart = sql`(SELECT E'\\n' || NULLIF(private.search_words(${term}), ''))`;
  const exact = or(
    hasLetter ? undefined : sql`${customers.phone} ILIKE ${literalPrefixPattern(term)} ESCAPE '!'`,
    phone === null ? undefined : eq(customers.phone, phone),
    lastDigits === undefined ? undefined : sql`${customers.phone} LIKE ${`%${lastDigits}`}`,
    memberCode === undefined ? undefined : eq(customers.memberCode, memberCode),
    sql`strpos(customers.search_words, ${wordsStart}) > 0`,
  );
  if (!hasLetter || showsFirstPageOnly(term)) return { match: sql`${exact}` };

  const keyStart = sql`(SELECT E'\\n' || form FROM private.search_key(private.search_words(${term})) AS form WHERE length(form) > 1)`;
  return {
    match: sql`(${exact} OR strpos(customers.search_key, ${keyStart}) > 0)`,
    rank: sql`CASE WHEN ${exact} THEN 0 ELSE 1 END`,
  };
}

export function memberPageQuery(
  tx: Pick<DatabaseTransaction, 'select'>,
  filters: readonly SQL[],
  page: MemberPage,
  options?: { membershipSummary?: SQL<MembershipSummary | null> },
) {
  const search = page.q === undefined ? undefined : memberSearch(page.q);
  const predicates = search === undefined ? [...filters] : [...filters, search.match];
  const rank = search?.rank;
  if (page.afterId !== undefined) {
    const anchorMatch = and(...predicates, eq(customers.id, page.afterId));
    if (rank === undefined) {
      const anchor = tx.select({ createdAt: customers.createdAt }).from(customers).where(anchorMatch);
      predicates.push(sql`(${customers.createdAt}, ${customers.id}) < ((${anchor}), ${page.afterId}::uuid)`);
    } else {
      const anchor = tx.select({ rank: sql`-(${rank})`, createdAt: customers.createdAt, id: customers.id })
        .from(customers).where(anchorMatch);
      predicates.push(sql`(-(${rank}), ${customers.createdAt}, ${customers.id}) < ${anchor}`);
    }
  }
  const selection = {
    ...getTableColumns(customers),
    membershipSummary: options?.membershipSummary ?? sql<MembershipSummary | null>`NULL::jsonb`,
  };
  return tx.select(selection).from(customers).where(and(...predicates))
    .orderBy(...(rank === undefined ? [] : [rank]), desc(customers.createdAt), desc(customers.id))
    .limit(page.limit + 1).offset(page.afterId === undefined ? page.offset : 0);
}
