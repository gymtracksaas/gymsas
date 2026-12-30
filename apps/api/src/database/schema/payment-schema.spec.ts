import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/pg-core';
import {
  idempotencyRequests,
  membershipPeriods,
  paymentReversals,
  payments,
  periodSettlements,
} from './index.js';

describe('payment domain SQL mapping', () => {
  it('maps membershipPeriods exactly', () => {
    const config = getTableConfig(membershipPeriods);
    expect(config.schema).toBe('app');
    expect(config.name).toBe('membership_periods');
    expect(config.columns.map((c) => c.name)).toEqual([
      'id',
      'organization_id',
      'site_id',
      'customer_id',
      'membership_id',
      'starts_on',
      'ends_on_exclusive',
      'due_date',
      'price_minor',
      'status',
      'exempt_reason',
      'created_at',
      'origin',
      'cancelled_at',
      'cancelled_by_auth_user_id',
      'cancel_reason',
      'offer_id',
      'offer_name',
      'normal_price_minor',
    ]);
    expect(membershipPeriods.origin.notNull).toBe(true);
    expect(membershipPeriods.cancelledAt.notNull).toBe(false);
    expect(membershipPeriods.cancelledByAuthUserId.notNull).toBe(false);
    expect(membershipPeriods.cancelReason.notNull).toBe(false);
    expect(config.foreignKeys.map((key) => [key.getName(), key.onDelete])).toEqual([
      ['membership_periods_membership_fkey', 'restrict'], ['membership_periods_offer_fkey', 'restrict'],
    ]);
    expect(config.foreignKeys[0].reference().columns.map((c) => c.name)).toEqual([
      'organization_id',
      'site_id',
      'customer_id',
      'membership_id',
    ]);
    expect(config.foreignKeys[0].onUpdate).toBe('cascade');
    expect(config.foreignKeys[0].onDelete).toBe('restrict');
    
    const checkNames = config.checks.map((c) => c.name);
    expect(checkNames).toContain('membership_periods_dates_check');
    expect(checkNames).toContain('membership_periods_price_check');
    expect(checkNames).toContain('membership_periods_status_check');
    expect(checkNames).toContain('membership_periods_exempt_check');
    expect(checkNames).toContain('membership_periods_expected_price_check');
    expect(checkNames).toContain('membership_periods_origin_check');
    expect(checkNames).toContain('membership_periods_cancel_check');
    expect(checkNames).toContain('membership_periods_offer_check');

    const indexNames = config.indexes.map((i) => i.config.name);
    const uniqueNames = config.uniqueConstraints?.map((c) => c.name) || [];
    expect(uniqueNames.concat(indexNames)).toContain('membership_periods_org_id_key');
    expect(indexNames).toContain('membership_periods_membership_idx');
    expect(indexNames).toContain('membership_periods_due_idx');
    expect(indexNames).toContain('membership_periods_offer_idx');
    expect(indexNames).toContain('membership_periods_org_starts_on_idx');

    // Documenting that membership_periods_no_overlap remains SQL-only
    // as EXCLUDE constraints are not cleanly supported natively by Drizzle.
  });

  it('maps payments exactly', () => {
    const config = getTableConfig(payments);
    expect(config.schema).toBe('app');
    expect(config.name).toBe('payments');
    expect(config.columns.map((c) => c.name)).toEqual([
      'id',
      'organization_id',
      'membership_period_id',
      'amount_minor',
      'currency',
      'method',
      'received_at',
      'recorded_at',
      'recorded_by_auth_user_id',
      'collected_site_id',
      'backdate_reason',
    ]);
    
    expect(payments.membershipPeriodId.notNull).toBe(false);

    const fkNames = config.foreignKeys.map((fk) => fk.getName());
    expect(fkNames).toContain('payments_period_fkey');
    expect(fkNames).toContain('payments_collection_site_fkey');

    const checkNames = config.checks.map((c) => c.name);
    expect(checkNames).toContain('payments_amount_check');
    expect(checkNames).toContain('payments_currency_check');
    expect(checkNames).toContain('payments_method_check');
    expect(checkNames).toContain('payments_backdate_reason_check');

    const indexNames = config.indexes.map((i) => i.config.name);
    const uniqueNames = config.uniqueConstraints?.map((c) => c.name) || [];
    expect(uniqueNames.concat(indexNames)).toContain('payments_org_id_key');
    expect(uniqueNames.concat(indexNames)).toContain('payments_org_period_id_key');
    expect(indexNames).toContain('payments_period_idx');
    expect(indexNames).toContain('payments_recorded_by_idx');
    expect(indexNames).toContain('payments_collection_site_idx');
    expect(indexNames).toContain('payments_org_received_at_idx');
    const summary = config.indexes.find((i) => i.config.name === 'payments_summary_collector_groups_idx');
    expect(summary?.config.columns.map((column) => 'name' in column ? column.name : null))
      .toEqual(['organization_id', 'collected_site_id', 'recorded_by_auth_user_id']);
    expect(summary?.config.where).toBeDefined();
  });

  it('maps periodSettlements exactly', () => {
    const config = getTableConfig(periodSettlements);
    expect(config.schema).toBe('app');
    expect(config.name).toBe('period_settlements');
    expect(config.columns.map((c) => c.name)).toEqual([
      'id',
      'organization_id',
      'membership_period_id',
      'payment_id',
      'created_at',
    ]);

    expect(config.foreignKeys).toHaveLength(1);
    expect(config.foreignKeys[0].getName()).toBe('period_settlements_payment_fkey');

    const uniqueNames = config.uniqueConstraints?.map((c) => c.name) || [];
    expect(uniqueNames).toContain('period_settlements_period_unique');
    expect(uniqueNames).toContain('period_settlements_payment_unique');
  });

  it('maps paymentReversals exactly', () => {
    const config = getTableConfig(paymentReversals);
    expect(config.schema).toBe('app');
    expect(config.name).toBe('payment_reversals');
    expect(config.columns.map((c) => c.name)).toEqual([
      'id',
      'organization_id',
      'payment_id',
      'reversed_by_auth_user_id',
      'reason',
      'reversed_at',
    ]);

    expect(config.foreignKeys).toHaveLength(1);
    expect(config.foreignKeys[0].getName()).toBe('payment_reversals_payment_fkey');

    const indexNames = config.indexes.map((i) => i.config.name);
    const uniqueNames = config.uniqueConstraints?.map((c) => c.name) || [];
    expect(uniqueNames).toContain('payment_reversals_payment_unique');
    expect(indexNames).toContain('payment_reversals_actor_idx');
    expect(indexNames).toContain('payment_reversals_org_reversed_at_idx');

    expect(config.checks.map((c) => c.name)).toContain('payment_reversals_reason_check');
  });

  it('maps idempotencyRequests exactly', () => {
    const config = getTableConfig(idempotencyRequests);
    expect(config.schema).toBe('private');
    expect(config.name).toBe('idempotency_requests');
    expect(config.columns.map((c) => c.name)).toEqual([
      'id',
      'organization_id',
      'actor_auth_user_id',
      'operation',
      'idempotency_key',
      'request_hash',
      'resource_type',
      'resource_id',
      'created_at',
    ]);

    const fkNames = config.foreignKeys.map((fk) => fk.getName());
    expect(fkNames).toContain('idempotency_requests_organization_id_fkey');

    const indexNames = config.indexes.map((i) => i.config.name);
    const uniqueNames = config.uniqueConstraints?.map((c) => c.name) || [];
    expect(uniqueNames).toContain('idempotency_requests_business_key');
    expect(indexNames).toContain('idempotency_requests_resource_idx');

    const checkNames = config.checks.map((c) => c.name);
    expect(checkNames).toContain('idempotency_requests_operation_check');
    expect(checkNames).toContain('idempotency_requests_key_check');
    expect(checkNames).toContain('idempotency_requests_hash_check');
    expect(checkNames).toContain('idempotency_requests_resource_type_check');
  });
});
