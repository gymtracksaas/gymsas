import { describe, expect, it } from 'vitest';
import type { Membership, MembershipPlan, Member, Page } from './resources.js';

/**
 * Compile-time proof of the frozen list envelope.
 *
 * `HasKey<T, K>` resolves to `true` only when `K` is a key of `T`, so these
 * two declarations fail typecheck if the envelope ever gains `total` or loses
 * `hasMore`. Runtime assertions below pin the produced key order.
 */
type HasKey<T, K extends PropertyKey> = K extends keyof T ? true : false;
type HasHasMore = HasKey<Page<unknown>, 'hasMore'>;
type HasTotal = HasKey<Page<unknown>, 'total'>;
const hasMoreIsRequired: HasHasMore = true;
const totalIsAbsent: HasTotal = false;

describe('frozen list envelope', () => {
  it('exposes hasMore and no total', () => {
    expect(hasMoreIsRequired).toBe(true);
    expect(totalIsAbsent).toBe(false);
  });
  it('produces exactly items, limit, offset and hasMore', () => {
    const page: Page<Member> = { items: [], limit: 25, offset: 0, hasMore: false };
    expect(Object.keys(page)).toEqual(['items', 'limit', 'offset', 'hasMore']);
    expect(page).not.toHaveProperty('total');
  });
  it('models the GYM-40 empty member list example exactly', () => {
    expect({
      items: [] as Member[],
      limit: 25,
      offset: 0,
      hasMore: false,
    } satisfies Page<Member>).toEqual({
      items: [],
      limit: 25,
      offset: 0,
      hasMore: false,
    });
  });
  it('applies the same envelope to plans and memberships', () => {
    const plans: Page<MembershipPlan> = {
      items: [],
      limit: 1,
      offset: 0,
      hasMore: true,
    };
    const memberships: Page<Membership> = {
      items: [],
      limit: 100,
      offset: 100000,
      hasMore: false,
    };
    expect(Object.keys(plans)).toEqual(['items', 'limit', 'offset', 'hasMore']);
    expect(Object.keys(memberships)).toEqual([
      'items',
      'limit',
      'offset',
      'hasMore',
    ]);
  });
});