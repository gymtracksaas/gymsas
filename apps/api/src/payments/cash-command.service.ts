import { receiptSnapshotColumn, receiptNumberColumn, type ReceiptSnapshot } from './receipt-snapshot.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { isPasswordInput, verifyPassword } from '../auth/verify-password.js';
import type { PermissionKey } from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { historyChanges } from '../admin-provisioning/history-changes.js';
import { CustomerDomainError, invalidRequest, type CustomerErrorCode } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  deferredInput,
  withCustomerRead,
  withCustomerWrite,
  type CustomerOperation,
  type CustomerPermissionCoGrant,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { enumValue, uuid, trimmedText } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import type { MembershipChanged } from '../memberships/membership-creation.js';
import { requeueMembersForAutoArchive } from '../member-auto-archive/requeue.js';
import { addStaffNotification } from '../notifications/notification-items.js';
import { bindStaffAdminScope } from '../staff/staff-scope.js';
import { cashPin, newVerifier, recordCashPayment, withCashGate } from './cash-code.js';
import { readPayablePeriod, readPayment } from './financial-read.service.js';
import { payloadHash, recordCommand, recordCommands, replay, type CommandIdentity } from './idempotency.js';
import { readReplacement, replacementInput, replacePayment, type PaymentReplacement } from './payment-replacement.js';
import { priceChangeCoGrant, priceChangeInput } from './price-change.js';
import { quoteDiffers, type QuoteChanged } from './quote.js';
import { idempotencyKey, moneyMinor, quoteVersion } from './validation.js';
import { decideFees, parseFeeSelection } from '../fees/fee-collection.js';
import { decideInsuranceCollection, recordCollectedInsurance } from '../insurance/insurance-payment.js';
import { membershipMember, requireActiveMember } from '../memberships/memberships-write.service.js';
import { addCalendarDays, conflict } from './calendar.js';

function ownerScope(organizationHeader: unknown) {
  return { organizationHeader, resource: 'membership-deadlines' as const };
}

const collectCoGrants: readonly CustomerPermissionCoGrant[] = [
  { resource: 'memberships', permission: 'periods.read' },
  { resource: 'memberships', permission: 'memberships.read' },
  { resource: 'members', permission: 'members.read' },
];

function collectScope(organizationHeader: unknown): CustomerOperation & { permission: PermissionKey } {
  return {
    organizationHeader,
    resource: 'memberships',
    permission: 'payments.collect',
    alsoRequireAcross: collectCoGrants,
  };
}

const returnSource = enumValue(['drawer', 'other'] as const);

const returnErrors = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  not_found: 'NOT_FOUND',
  conflict: 'BUSINESS_CONFLICT',
} as const satisfies Record<string, CustomerErrorCode>;

type ReturnResult =
  | { state: 'returned' | 'authorized'; siteId: string; memberId: string; memberCode: string; membershipId: string | null }
  | { state: keyof typeof returnErrors };

function returnMessage(amountMinor: string, memberCode: string): string {
  const minor = BigInt(amountMinor);
  const amount = `${minor / 100n},${(minor % 100n).toString().padStart(2, '0')} MAD`;
  return `Le propriétaire a noté que vous avez rendu ${amount} au membre ${memberCode}.`;
}

async function payerWithoutPeriod(tx: DatabaseTransaction, organizationId: string, paymentId: string): Promise<string> {
  const [row] = await tx.execute<{ memberId: string | null }>(sql`
    SELECT customer_id AS "memberId" FROM app.payments
    WHERE organization_id = ${organizationId} AND id = ${paymentId}`);
  if (!row?.memberId) throw new CustomerDomainError('NOT_FOUND');
  return row.memberId;
}

type CancelledTerms = {
  resourceId: string;
  siteId: string;
  operation: 'membership.payment_cancelled' | 'membership.settlement_cancelled' | 'membership.unpaid_again';
  planName: string;
  priceMinor: string;
  startDate: string;
  endDate: string;
};

async function cancelledTerms(tx: DatabaseTransaction, organizationId: string, periodId: string | null): Promise<CancelledTerms[]> {
  if (periodId === null) return [];
  return tx.execute<CancelledTerms>(sql`
    SELECT membership.id AS "resourceId", period.site_id AS "siteId", plan.name AS "planName", period.price_minor::text AS "priceMinor",
      period.starts_on::text AS "startDate", (period.ends_on_exclusive - 1)::text AS "endDate",
      CASE WHEN period.status <> 'cancelled' THEN 'membership.unpaid_again'
        WHEN membership.status = 'cancelled' THEN 'membership.payment_cancelled'
        ELSE 'membership.settlement_cancelled' END AS operation
    FROM app.membership_periods AS period
    JOIN app.memberships AS membership
      ON membership.organization_id = period.organization_id AND membership.id = period.membership_id
    JOIN app.membership_plans AS plan
      ON plan.organization_id = membership.organization_id AND plan.id = membership.membership_plan_id
    WHERE period.organization_id = ${organizationId} AND period.id = ${periodId}`);
}

@Injectable()
export class CashCommandService {
  constructor(
    private readonly database: DatabaseService,
    private readonly config: ConfigService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async configure(user: AuthenticatedUser, organizationHeader: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const body = bodyRecord(input, ['pin', 'password']);
      const pin = cashPin(body.pin);
      if (!isPasswordInput(body.password)) invalidRequest();
      return { pin, password: body.password };
    });
    await withCustomerRead(
      this.database,
      user,
      { ...collectScope(organizationHeader), rbacRollout: this.rbacRollout },
      async () => undefined,
      deferred.validate,
    );
    const { pin, password } = deferred.value();
    await verifyPassword(this.config, user, password);
    const verifier = await newVerifier(pin);
    return withCustomerWrite(this.database, user, { ...collectScope(organizationHeader), rbacRollout: this.rbacRollout }, async (tx, scope) => {
      await tx.execute(sql`INSERT INTO private.staff_cash_pins (organization_id, auth_user_id)
        VALUES (${scope.organizationId}, ${user.id})
        ON CONFLICT (organization_id, auth_user_id) DO UPDATE SET failures=0, blocked_until=NULL`);
      await tx.execute(sql`INSERT INTO private.staff_cash_pin_verifiers (organization_id, auth_user_id, verifier)
        VALUES (${scope.organizationId}, ${user.id}, ${verifier})
        ON CONFLICT (organization_id, auth_user_id) DO UPDATE SET verifier=excluded.verifier`);
      return { configured: true };
    }, deferred.validate);
  }

  async setPolicy(user: AuthenticatedUser, organizationHeader: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const body = bodyRecord(input, ['cashPinRequired']);
      if (typeof body.cashPinRequired !== 'boolean') invalidRequest();
      return { cashPinRequired: body.cashPinRequired };
    });
    return this.authorize(user, ownerScope(organizationHeader), async (tx, scope) => {
      const { cashPinRequired } = deferred.value();
      const [saved] = await tx.execute<{ previouslyRequired: boolean }>(sql`
        INSERT INTO app.organization_cash_settings (organization_id, cash_pin_required, updated_by_auth_user_id)
        VALUES (${scope.organizationId}, ${cashPinRequired}, ${user.id})
        ON CONFLICT (organization_id) DO UPDATE SET
          cash_pin_required = excluded.cash_pin_required,
          updated_at = now(),
          updated_by_auth_user_id = excluded.updated_by_auth_user_id
        RETURNING COALESCE((
          SELECT previous.cash_pin_required FROM app.organization_cash_settings AS previous
          WHERE previous.organization_id = ${scope.organizationId}
        ), false) AS "previouslyRequired"
      `);
      if (!saved) throw new CustomerDomainError('INTERNAL_ERROR');
      if (saved.previouslyRequired !== cashPinRequired) {
        await recordAuditEvent(tx, {
          actorAuthUserId: user.id,
          eventType: 'settings.cash_pin_policy_updated',
          organizationId: scope.organizationId,
          resourceType: 'cash_settings',
          resourceId: scope.organizationId,
          metadata: { changes: historyChanges({ cashPinRequired: saved.previouslyRequired }, { cashPinRequired }) },
          history: { category: 'settings' },
        });
      }
      return { cashPinRequired };
    }, undefined, deferred.validate);
  }

  collect(user: AuthenticatedUser, organizationHeader: unknown, rawKey: unknown, input: unknown):
    Promise<Awaited<ReturnType<typeof readPayment>> | QuoteChanged> {
    const deferred = deferredInput(() => {
      const body = bodyRecord(input, ['pin', 'periodId', 'amountMinor', 'quoteVersion', 'priceChange', 'feeSelections', 'feeVersion', 'feeAmountMinor']);
      const amountMinor = moneyMinor(body.amountMinor);
      return {
        key: idempotencyKey(rawKey),
        payload: { periodId: uuid(body.periodId), amountMinor, ...priceChangeInput(body, BigInt(amountMinor)), ...parseFeeSelection(body) },
        confirmedVersion: quoteVersion(body.quoteVersion),
        pin: body.pin === undefined ? null : cashPin(body.pin),
      };
    });
    return this.authorize(user, {
      ...collectScope(organizationHeader),
      alsoRequireAcross: () => deferred.value().payload.priceChange ? [...collectCoGrants, priceChangeCoGrant] : collectCoGrants,
      rbacRollout: this.rbacRollout,
    }, async (tx, scope) => {
      const { key, payload, confirmedVersion } = deferred.value();
      const cmd: CommandIdentity = { organizationId: scope.organizationId, actorAuthUserId: user.id, key, operation: 'payment.record' };
      const previous = await replay(tx, cmd, payload);
      if (previous.resourceId) return readPayment(tx, scope, previous.resourceId);
      const { period, quote, feeDecision } = await readPayablePeriod(tx, scope, payload.periodId);
      if (quote === null) conflict();
      if (quoteDiffers(quote, confirmedVersion)) {
        return { quoteChanged: {
          siteId: period.siteId, startDate: period.startsOn, endDate: addCalendarDays(period.endsOnExclusive, -1), quote,
        } };
      }
      if (quote.totalMinor !== payload.amountMinor || (period.offer && payload.priceChange)) conflict();
      const fees = decideFees(feeDecision, 'debt', { periodId: period.id, quoteVersion: quote.version, priceChange: payload.priceChange }, payload);
      if ('changed' in fees) return { quoteChanged: { siteId: period.siteId, startDate: period.startsOn,
        endDate: addCalendarDays(period.endsOnExclusive, -1), quote, feeConfirmation: fees.changed } };
      const payment = fees.lines.length ? await recordCollectedInsurance(tx, scope, {
        memberId: period.memberId, siteId: period.siteId, periodId: period.id, membershipId: period.membershipId,
        membershipMinor: period.priceMinor, payMembership: true, insurance: null, fees: fees.lines, mode: 'debt',
        actorId: user.id, priceChange: payload.priceChange,
      }) : await recordCashPayment(tx, scope.organizationId, period.id, period.priceMinor, user.id, period.siteId, {
        priceChange: payload.priceChange && {
          ...payload.priceChange, memberId: period.memberId, membershipId: period.membershipId,
        },
      });
      await recordCommand(tx, cmd, previous.hash, 'payment', payment.id);
      return readPayment(tx, scope, payment.id);
    }, () => deferred.value().pin, deferred.validate);
  }

  async collectInsurance(user: AuthenticatedUser, organizationHeader: unknown, rawKey: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const body = bodyRecord(input, ['memberId', 'siteId', 'quoteVersion', 'pin']);
      const version = quoteVersion(body.quoteVersion);
      return {
        key: idempotencyKey(rawKey), memberId: uuid(body.memberId), siteId: uuid(body.siteId), version,
        pin: version === undefined ? undefined : body.pin === undefined ? null : cashPin(body.pin),
      };
    });
    try {
      return await withCashGate(this.database, user, {
        organizationHeader, resource: 'memberships', permission: 'payments.collect',
        alsoRequireAcross: [{ resource: 'members', permission: 'members.read' }],
        rbacRollout: this.rbacRollout, resolveSiteId: () => deferred.value().siteId,
      }, () => deferred.value().pin, async () => ({ applies: true }), async (tx, scope) => {
        const { key, memberId, siteId, version } = deferred.value();
        const command = { organizationId: scope.organizationId, actorAuthUserId: user.id, key, operation: 'insurance.collect' };
        const member = await membershipMember(tx, scope, memberId, null);
        requireActiveMember(member, siteId);
        const payload = { memberId, siteId, version };
        const previous = await replay(tx, command, payload);
        if (previous.resourceId) {
          const [receipt] = await tx.execute<{ paymentId: string; memberId: string; siteId: string; amountMinor: string;
            startsOn: string; endsOn: string | null; kind: string; recordedAt: string; cancelledAt: string | null; receiptNumber: string | null; receiptSnapshot: ReceiptSnapshot | null }>(sql`
            SELECT insurance.payment_id AS "paymentId", insurance.customer_id AS "memberId",
              payment.collected_site_id AS "siteId", insurance.price_minor::text AS "amountMinor",
              insurance.starts_on::text AS "startsOn", insurance.ends_on::text AS "endsOn", insurance.kind,
              payment.recorded_at::text AS "recordedAt", reversal.reversed_at::text AS "cancelledAt", ${receiptNumberColumn(sql`payment.organization_id`,sql`payment.id`)} AS "receiptNumber", ${receiptSnapshotColumn(sql`payment.organization_id`,sql`payment.id`)} AS "receiptSnapshot"
            FROM app.member_insurance_periods insurance JOIN app.payments payment
              ON payment.organization_id = insurance.organization_id AND payment.id = insurance.payment_id
            LEFT JOIN app.payment_reversals reversal ON reversal.organization_id = payment.organization_id AND reversal.payment_id = payment.id
            WHERE insurance.organization_id = ${scope.organizationId}::uuid AND insurance.payment_id = ${previous.resourceId}::uuid
              AND insurance.customer_id = ${memberId}::uuid`);
          if (!receipt) throw new CustomerDomainError('NOT_FOUND');
          const { cancelledAt, ...saved } = receipt;
          return { receipt: { ...saved, recordedAt: new Date(saved.recordedAt).toISOString(),
            ...(cancelledAt ? { cancelledAt: new Date(cancelledAt).toISOString() } : {}) } };
        }
        const insurance = decideInsuranceCollection(member.insuranceDecision, { membershipStartsOn: null, selected: true });
        if (insurance.status !== 'due') return { status: insurance.status };
        const currentVersion = payloadHash({ memberId, siteId, insurance });
        if (version !== currentVersion) return { quote: { ...insurance, version: currentVersion } };
        const paid = await recordCollectedInsurance(tx, scope, {
          memberId, siteId, periodId: null, membershipId: null, membershipMinor: '0', payMembership: false,
          insurance, actorId: user.id,
        });
        await recordCommand(tx, command, previous.hash, 'payment', paid.id);
        return { receipt: { paymentId: paid.id, memberId, siteId, amountMinor: insurance.priceMinor, startsOn: insurance.startsOn,
          endsOn: insurance.endsOn, kind: insurance.kind, recordedAt: paid.recordedAt.toISOString(), ...(paid.snapshot ? { receiptNumber: paid.snapshot.receiptNumber, receiptSnapshot: paid.snapshot } : {}) } };
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async collectFees(user: AuthenticatedUser, organizationHeader: unknown, rawKey: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const body = bodyRecord(input, ['memberId', 'siteId', 'feeSelections', 'feeVersion', 'feeAmountMinor', 'pin']);
      const fees = parseFeeSelection(body);
      return { key: idempotencyKey(rawKey), memberId: uuid(body.memberId), siteId: uuid(body.siteId), fees,
        pin: fees.feeVersion === undefined ? undefined : body.pin === undefined ? null : cashPin(body.pin) };
    });
    try {
      return await withCashGate(this.database, user, {
        organizationHeader, resource: 'memberships', permission: 'payments.collect',
        alsoRequireAcross: [{ resource: 'members', permission: 'members.read' }],
        rbacRollout: this.rbacRollout, resolveSiteId: () => deferred.value().siteId,
      }, () => deferred.value().pin, async () => ({ applies: true }), async (tx, scope) => {
        const { key, memberId, siteId, fees } = deferred.value();
        const command = { organizationId: scope.organizationId, actorAuthUserId: user.id, key, operation: 'fee.collect' };
        const member = await membershipMember(tx, scope, memberId, null);
        requireActiveMember(member, siteId);
        const previous = await replay(tx, command, { memberId, siteId, fees });
        if (previous.resourceId) return { receipt: await readPayment(tx, scope, previous.resourceId) };
        const selected = decideFees(member.feeDecision, 'standalone', { memberId, siteId }, fees);
        if ('changed' in selected) return { feeConfirmation: selected.changed };
        if (!selected.lines.length) return { feeConfirmation: { choices: [], version: payloadHash({ memberId, siteId, empty: true }) } };
        const payment = await recordCollectedInsurance(tx, scope, {
          memberId, siteId, periodId: null, membershipId: null, membershipMinor: '0', payMembership: false,
          insurance: null, fees: selected.lines, mode: 'standalone', actorId: user.id,
        });
        await recordCommand(tx, command, previous.hash, 'payment', payment.id);
        return { receipt: await readPayment(tx, scope, payment.id) };
      }, deferred.validate);
    } catch (error) { throw translateCustomerDatabaseError(error); }
  }

  correct(user: AuthenticatedUser, organizationHeader: unknown, rawKey: unknown, rawId: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const id = uuid(rawId);
      const body = bodyRecord(input, ['pin', 'reason']);
      return {
        id,
        key: idempotencyKey(rawKey),
        payload: { paymentId: id, reason: trimmedText(body.reason, 500) },
        pin: body.pin === undefined ? null : cashPin(body.pin),
      };
    });
    return this.authorize(user, ownerScope(organizationHeader), async (tx, scope) => {
      const { id, key, payload } = deferred.value();
      const cmd = { organizationId: scope.organizationId, actorAuthUserId: user.id, key, operation: 'payment.reverse' };
      const previous = await replay(tx, cmd, payload);
      await bindStaffAdminScope(tx, scope);
      const receipt = await readPayment(tx, scope, id);
      if (previous.resourceId) return receipt;
      if (receipt.reversal) conflict();
      const memberId = receipt.memberId ?? await payerWithoutPeriod(tx, scope.organizationId, id);
      await tx.execute(sql`INSERT INTO app.payment_reversals (organization_id,payment_id,reversed_by_auth_user_id,reason)
        VALUES (${scope.organizationId},${id},${user.id},${payload.reason})`);
      const undone = await cancelledTerms(tx, scope.organizationId, receipt.membershipPeriodId);
      await recordCommands(tx, [{
        command: cmd,
        hash: previous.hash,
        resourceType: 'payment',
        resourceId: id,
        metadata: { amountMinor: receipt.amountMinor, membershipId: receipt.membershipId },
        history: {
          category: 'payment',
          siteId: receipt.collectedSiteId,
          memberId,
          personal: { reason: payload.reason },
        },
      }, ...undone.map(({ operation, resourceId, siteId, ...terms }) => ({
        command: { ...cmd, operation },
        hash: previous.hash,
        resourceType: 'membership',
        resourceId,
        metadata: terms,
        history: {
          category: 'membership' as const,
          siteId,
          memberId,
          personal: { reason: payload.reason },
        },
      }))]);
      await requeueMembersForAutoArchive(tx, this.config, scope.organizationId, [memberId]);
      return readPayment(tx, scope, id);
    }, () => deferred.value().pin, deferred.validate);
  }

  giveBack(user: AuthenticatedUser, organizationHeader: unknown, rawKey: unknown, rawId: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const id = uuid(rawId);
      const body = bodyRecord(input, ['pin', 'amountMinor', 'staffMembershipId', 'source']);
      return {
        id,
        key: idempotencyKey(rawKey),
        payload: {
          paymentId: id,
          amountMinor: moneyMinor(body.amountMinor),
          staffMembershipId: uuid(body.staffMembershipId),
          source: returnSource(body.source),
        },
        pin: body.pin === undefined ? null : cashPin(body.pin),
      };
    });
    return this.authorize(user, ownerScope(organizationHeader), async (tx, scope) => {
      const { id, key, payload } = deferred.value();
      const { amountMinor, staffMembershipId, source } = payload;
      const { organizationId } = scope;
      await bindStaffAdminScope(tx, scope);
      const command = { organizationId, actorAuthUserId: user.id, key, operation: 'payment.return' };
      const previous = await replay(tx, command, payload);
      if (previous.resourceId) return readPayment(tx, scope, id);
      const [row] = await tx.execute<{ result: ReturnResult }>(sql`
        SELECT private.record_payment_return(
          ${organizationId}::uuid, ${id}::uuid, ${amountMinor}::bigint, ${staffMembershipId}::uuid, ${source}::text
        ) AS result
      `);
      if (!row?.result) throw new CustomerDomainError('INTERNAL_ERROR');
      if (row.result.state !== 'returned' && row.result.state !== 'authorized') throw new CustomerDomainError(returnErrors[row.result.state]);
      const { siteId, memberId, memberCode, membershipId } = row.result;
      await recordCommands(tx, [{
        command,
        hash: previous.hash,
        resourceType: 'payment',
        resourceId: id,
        metadata: { amountMinor, membershipId, staffMembershipId, source, ...(row.result.state === 'authorized' ? { authorizationOnly: true } : {}) },
        ...(row.result.state === 'returned' && source === 'other' ? { history: { category: 'payment' as const, siteId, memberId } } : {}),
      }]);
      if (row.result.state === 'returned' && staffMembershipId !== scope.membershipId) {
        await addStaffNotification(tx, {
          organizationId,
          recipients: [staffMembershipId],
          siteId,
          eventKey: `payment.returned:${id}`,
          message: returnMessage(amountMinor, memberCode),
          link: `/dashboard/members/${memberId}?organization=${organizationId}`,
        });
      }
      return readPayment(tx, scope, id);
    }, () => deferred.value().pin, deferred.validate);
  }

  async replace(user: AuthenticatedUser, organizationHeader: unknown, rawKey: unknown, rawId: unknown, input: unknown):
    Promise<PaymentReplacement | MembershipChanged> {
    const deferred = deferredInput(() => ({ key: idempotencyKey(rawKey), ...replacementInput(uuid(rawId), input) }));
    try {
      return await this.authorize(user, ownerScope(organizationHeader), async (tx, scope) => {
        const { key, payload } = deferred.value();
        const command = { organizationId: scope.organizationId, actorAuthUserId: user.id, key, operation: 'payment.replace' };
        const { resourceId, hash } = await replay(tx, command, payload);
        await bindStaffAdminScope(tx, scope);
        if (resourceId !== undefined) return readReplacement(tx, scope, resourceId);
        return replacePayment(tx, scope, { command, hash, payload });
      }, () => deferred.value().pin, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  private authorize<T>(user: AuthenticatedUser, operation: CustomerOperation,
    work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
    pin?: () => string | null | undefined, validate?: () => void) {
    return withCashGate(this.database, user, operation, pin ?? (() => undefined),
      async () => ({ applies: true }), work, validate);
  }
}
