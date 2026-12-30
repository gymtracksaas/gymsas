import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { customers, membershipPlans, memberships, memberArchiveEvents,
  memberReminders, memberSiteMoves, offerPlans, offers, organizationMessageTexts } from './index.js';
import {
  toMember,
  toMembershipPlan,
  toMembership,
} from '../../customer-domain/contracts/resources.js';

describe('canonical customer SQL mapping', () => {
  it.each([
    [
      customers,
      'customers',
      [
        'id',
        'organization_id',
        'site_id',
        'full_name',
        'first_name',
        'last_name',
        'phone',
        'email',
        'status',
        'created_at',
        'updated_at',
        'member_number',
        'photo_version',
        'member_code',
        'archived_at',
        'import_draft_id',
      ],
      3,
      7,
      5,
    ],
    [
      membershipPlans,
      'membership_plans',
      [
        'id',
        'organization_id',
        'name',
        'description',
        'duration_months',
        'price',
        'currency',
        'is_active',
        'calendar_rule_id',
        'created_at',
        'updated_at',
      ],
      1,
      1,
      5,
    ],
    [
      memberships,
      'memberships',
      [
        'id',
        'organization_id',
        'site_id',
        'customer_id',
        'membership_plan_id',
        'start_date',
        'end_date',
        'price_minor',
        'interval_months',
        'calendar_rule_id',
        'currency',
        'status',
        'imported_from_file',
        'created_at',
        'updated_at',
      ],
      4,
      4,
      6,
    ],
  ] as const)(
    'maps %s exactly',
    (table, name, columns, fkCount, indexCount, checkCount) => {
      const config = getTableConfig(table);
      expect(config.schema).toBe('app');
      expect(config.name).toBe(name);
      expect(config.columns.map((column) => column.name)).toEqual(columns);
      expect(config.foreignKeys).toHaveLength(fkCount);
      expect(config.foreignKeys[0].getName()).toBe(
        `${name}_organization_id_fkey`,
      );
      expect(config.foreignKeys.every((fk) => fk.onDelete === 'restrict')).toBe(
        true,
      );
      expect(config.indexes).toHaveLength(indexCount);
      expect(config.checks).toHaveLength(checkCount);
      expect(table.id.hasDefault).toBe(true);
      expect(table.createdAt.getSQLType()).toBe('timestamp with time zone');
    },
  );
  it('preserves numeric precision, nullability and composite foreign keys', () => {
    expect(membershipPlans.price.getSQLType()).toBe('numeric(12, 2)');
    expect(membershipPlans.price.mapFromDriverValue('9999999999.99')).toBe(
      '9999999999.99',
    );
    expect(customers.memberNumber.generatedIdentity?.type).toBe('always');
    expect(customers.memberCode.getSQLType()).toBe('integer');
    expect(customers.memberCode.notNull).toBe(true);
    expect(customers.phone.notNull).toBe(false);
    expect(customers.email.notNull).toBe(false);
    expect(membershipPlans.description.notNull).toBe(false);
    expect(membershipPlans.currency.default).toBe('MAD');
    expect(memberships.startDate.getSQLType()).toBe('date');
    expect(
      getTableConfig(memberships).foreignKeys.map((fk) =>
        fk.reference().columns.map((c) => c.name),
      ),
    ).toEqual([
      ['organization_id'],
      ['organization_id', 'site_id'],
      ['organization_id', 'site_id', 'customer_id'],
      ['organization_id', 'membership_plan_id'],
    ]);
    expect(getTableConfig(memberships).foreignKeys
      .filter((fk) => fk.onUpdate === 'cascade').map((fk) => fk.getName())).toEqual(['memberships_customer_fkey']);
  });
  it('maps the member site moves', () => {
    const config = getTableConfig(memberSiteMoves);
    expect([config.schema, config.name]).toEqual(['app', 'member_site_moves']);
    expect(config.columns.map((column) => column.name)).toEqual([
      'id', 'organization_id', 'customer_id', 'from_site_id', 'to_site_id', 'moved_at', 'moved_by_auth_user_id',
    ]);
    expect(memberSiteMoves.id.generatedIdentity?.type).toBe('always');
    expect(config.foreignKeys.map((fk) => fk.getName())).toEqual([
      'member_site_moves_customer_fkey', 'member_site_moves_from_site_fkey', 'member_site_moves_to_site_fkey',
    ]);
    expect(config.indexes.map((item) => item.config.name)).toEqual(['member_site_moves_customer_idx']);
  });
  it('maps the member archive record', () => {
    const config = getTableConfig(memberArchiveEvents);
    expect([config.schema, config.name]).toEqual(['app', 'member_archive_events']);
    expect(config.columns.map((column) => column.name)).toEqual([
      'id', 'organization_id', 'customer_id', 'action', 'origin', 'occurred_at', 'actor_auth_user_id',
    ]);
    expect(config.foreignKeys.map((fk) => fk.getName())).toEqual(['member_archive_events_customer_fkey']);
    expect(config.indexes.map((item) => item.config.name)).toEqual([
      'member_archive_events_customer_idx', 'member_archive_events_automatic_org_idx',
    ]);
  });
  it('maps the confirmed member reminders', () => {
    const config = getTableConfig(memberReminders);
    expect([config.schema, config.name]).toEqual(['app', 'member_reminders']);
    expect(config.columns.map((column) => column.name)).toEqual([
      'id', 'organization_id', 'customer_id', 'membership_id', 'period_id', 'kind', 'language', 'subject_date',
      'sent_at', 'sent_by_auth_user_id', 'sent_by_name',
    ]);
    expect(config.columns.filter((column) => !column.notNull).map((column) => column.name)).toEqual(['period_id', 'sent_by_name']);
    expect(config.foreignKeys.map((fk) => [fk.getName(), fk.onDelete])).toEqual([
      ['member_reminders_customer_fkey', 'restrict'], ['member_reminders_membership_fkey', 'restrict'],
      ['member_reminders_period_fkey', 'restrict'],
    ]);
    expect(config.indexes.map((item) => item.config.name)).toEqual(['member_reminders_customer_idx', 'member_reminders_membership_idx']);
  });
  it('maps the message texts of a gym', () => {
    const config = getTableConfig(organizationMessageTexts);
    expect([config.schema, config.name]).toEqual(['app', 'organization_message_texts']);
    expect(config.columns.map((column) => column.name)).toEqual([
      'organization_id', 'message', 'language', 'body', 'closing', 'updated_at',
    ]);
    expect(config.columns.filter((column) => !column.notNull).map((column) => column.name)).toEqual(['closing']);
    expect(config.primaryKeys.map((key) => key.columns.map((column) => column.name))).toEqual([['organization_id', 'message', 'language']]);
    expect(config.foreignKeys.map((fk) => [fk.getName(), fk.onDelete])).toEqual([['organization_message_texts_organization_fkey', 'cascade']]);
  });
  it('maps the offers of a gym and their plans', () => {
    const offer = getTableConfig(offers);
    expect([offer.schema, offer.name]).toEqual(['app', 'offers']);
    expect(offer.columns.map((column) => column.name)).toEqual([
      'id', 'organization_id', 'name', 'audience', 'reduction', 'amount_minor', 'percent_off', 'starts_on', 'ends_on',
      'stopped_at', 'created_at',
    ]);
    expect(offer.columns.filter((column) => !column.notNull).map((column) => column.name))
      .toEqual(['amount_minor', 'percent_off', 'starts_on', 'ends_on', 'stopped_at']);
    expect(offer.foreignKeys.map((fk) => [fk.getName(), fk.onDelete])).toEqual([['offers_organization_fkey', 'restrict']]);
    const chosen = getTableConfig(offerPlans);
    expect(chosen.primaryKeys.map((key) => key.columns.map((column) => column.name)))
      .toEqual([['organization_id', 'offer_id', 'membership_plan_id']]);
    expect(chosen.foreignKeys.map((fk) => [fk.getName(), fk.onDelete]))
      .toEqual([['offer_plans_offer_fkey', 'cascade'], ['offer_plans_plan_fkey', 'restrict']]);
    expect(chosen.indexes.map((item) => item.config.name)).toEqual(['offer_plans_plan_idx']);
  });
  it('maps public names and exact values without SQL aliases leaking', () => {
    const base = {
      id: 'synthetic',
      organizationId: 'atlas',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-02T00:00:00Z'),
    };
    expect(
      toMember({
        ...base,
        memberNumber: 1n,
        memberCode: 100,
        photoVersion: null,
        archivedAt: null,
        siteId: 'site',
        fullName: 'A B',
        firstName: 'A',
        lastName: 'B',
        phone: null,
        email: null,
        status: 'active',
      }),
    ).toMatchObject({ phone: null, createdAt: '2026-01-01T00:00:00.000Z' });
    expect(
      toMembershipPlan({
        ...base,
        name: 'P',
        description: null,
        durationMonths: 1,
        price: '250.00',
        currency: 'MAD',
        isActive: true,
        calendarRuleId: 'calendar_anniversary_v1',
      }).price,
    ).toBe('250.00');

    const publicPlan = toMembershipPlan({
      ...base,
      name: 'P',
      description: null,
      durationMonths: 1,
      price: '250.00',
      currency: 'MAD',
      isActive: true,
      calendarRuleId: 'calendar_anniversary_v1',
    });
    expect(publicPlan).not.toHaveProperty('calendarRuleId');

    const publicMembership = toMembership({
      ...base,
      siteId: 'site',
      customerId: 'customer',
      membershipPlanId: 'plan',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
      priceMinor: 25000n,
      intervalMonths: 1,
      currency: 'MAD',
      calendarRuleId: 'calendar_anniversary_v1',
      status: 'active',
      importedFromFile: false,
    });
    expect(publicMembership).toMatchObject({
      memberId: 'customer',
      planId: 'plan',
    });
    expect(publicMembership).not.toHaveProperty('customerId');
    expect(publicMembership).not.toHaveProperty('membershipPlanId');
    expect(publicMembership).not.toHaveProperty('priceMinor');
    expect(publicMembership).not.toHaveProperty('intervalMonths');
    expect(publicMembership).not.toHaveProperty('calendarRuleId');
    expect(publicMembership).not.toHaveProperty('currency');
    expect(publicMembership).not.toHaveProperty('importedFromFile');
  });
});
