import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { historyChanges, type HistoryChange } from '../admin-provisioning/history-changes.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { deferredInput, readCustomerScope, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import type { Pagination } from '../customer-domain/validation/query.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { membershipPlans } from '../database/schema/membership-plans.schema.js';
import { offers } from '../database/schema/offers.schema.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { minorUnits } from '../payments/quote.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import { offerResult } from './plan-offers.js';
import { offerInput, offerPrice, offerStateInput, type OfferInput } from './offer.js';

type OfferState = 'planned' | 'active' | 'ended';

type OfferRow = {
  id: string;
  name: string;
  audience: OfferInput['audience'];
  reduction: OfferInput['reduction'];
  amountMinor: string | null;
  percentOff: number | null;
  startsOn: string | null;
  endsOn: string | null;
  state: OfferState;
  uses?: number;
  collectedMinor?: string;
};

type OfferListRow = OfferRow & { plans: { id: string; name: string; isActive: boolean; price: string }[] };

type Offer = OfferRow & {
  plans: { id: string; name: string; isActive: boolean; priceMinor: string; offerPriceMinor: string | null }[];
};

type OfferPage = { items: Offer[]; limit: number; offset: number; hasMore: boolean };

type OfferTerms = Pick<OfferInput, 'name' | 'audience' | 'reduction' | 'amountMinor' | 'percentOff' | 'startsOn' | 'endsOn'>;

type OfferEvent = 'offer.created' | 'offer.updated' | 'offer.started' | 'offer.stopped' | 'offer.deleted';

const offerColumns = sql`offer.id, offer.name, offer.audience, offer.reduction,
  offer.amount_minor::text AS "amountMinor", offer.percent_off AS "percentOff",
  offer.starts_on::text AS "startsOn", offer.ends_on::text AS "endsOn"`;

const offerState = (today: SQL) => sql`CASE
  WHEN offer.stopped_at IS NOT NULL OR offer.ends_on < ${today} THEN 'ended'
  WHEN offer.starts_on <= ${today} THEN 'active'
  ELSE 'planned' END`;

const pageOrder = sql`CASE offer.state WHEN 'active' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END, offer.created_at DESC, offer.id`;

const gymToday = sql<string>`(now() AT TIME ZONE ${organizations.timezone})::date::text`;

function calendar(organizationId: string, siteId: string | undefined): SQL {
  return siteId === undefined
    ? sql`SELECT (now() AT TIME ZONE gym.timezone)::date AS today FROM app.organizations AS gym WHERE gym.id = ${organizationId}`
    : sql`SELECT (now() AT TIME ZONE site.timezone)::date AS today FROM app.sites AS site
        WHERE site.organization_id = ${organizationId} AND site.id = ${siteId}`;
}

function toOffer({ plans, ...offer }: OfferListRow): Offer {
  const reduction = {
    reduction: offer.reduction,
    amountMinor: offer.amountMinor === null ? null : BigInt(offer.amountMinor),
    percentOff: offer.percentOff,
  };
  return {
    ...offer,
    plans: plans.map(({ id, name, isActive, price }) => {
      const priceMinor = minorUnits(price);
      return {
        id, name, isActive, priceMinor: priceMinor.toString(),
        offerPriceMinor: offerPrice(priceMinor, reduction)?.toString() ?? null,
      };
    }),
  };
}

function decimalAmount(minor: bigint): string {
  const digits = minor.toString().padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function recordedTerms(terms: OfferTerms, planNames: readonly string[]) {
  const { name, audience, reduction, amountMinor, percentOff, startsOn, endsOn } = terms;
  const amount = amountMinor === null ? null : decimalAmount(amountMinor);
  return {
    name,
    audience,
    offerPrice: reduction === 'price' ? amount : null,
    amountOff: reduction === 'amount' ? amount : null,
    percentOff,
    startsOn,
    endsOn,
    offerPlans: planNames.toSorted((left, right) => left.localeCompare(right, 'fr')).join(', '),
  };
}

async function recordOfferChange(
  tx: DatabaseTransaction,
  user: AuthenticatedUser,
  eventType: OfferEvent,
  offer: { id: string; organizationId: string; name: string },
  changes: Record<string, HistoryChange>,
): Promise<void> {
  await recordAuditEvent(tx, {
    actorAuthUserId: user.id,
    eventType,
    organizationId: offer.organizationId,
    resourceType: 'offer',
    resourceId: offer.id,
    metadata: { name: offer.name, changes },
    history: { category: 'plan' },
  });
}

async function readOffer(tx: DatabaseTransaction, organizationId: string, offerId: string) {
  const [row] = await runObservedDatabaseTransaction('offer_read', async () => tx
    .execute<OfferRow & { today: string; planNames: string[] }>(sql`
      SELECT ${offerColumns}, ${offerState(sql`clock.today`)} AS state, clock.today::text AS today,
        to_jsonb(ARRAY(
          SELECT plan.name::text FROM app.offer_plans AS chosen
          JOIN app.membership_plans AS plan
            ON plan.organization_id = chosen.organization_id AND plan.id = chosen.membership_plan_id
          WHERE chosen.organization_id = offer.organization_id AND chosen.offer_id = offer.id
        )) AS "planNames"
      FROM app.offers AS offer CROSS JOIN (${calendar(organizationId, undefined)}) AS clock
      WHERE offer.organization_id = ${organizationId} AND offer.id = ${offerId}
    `));
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return row;
}

async function checkedPlanNames(tx: DatabaseTransaction, organizationId: string, input: OfferInput): Promise<string[]> {
  const plans = await runObservedDatabaseTransaction('offer_plans_read', async () => tx
    .select({ name: membershipPlans.name, price: membershipPlans.price, today: gymToday })
    .from(membershipPlans)
    .innerJoin(organizations, eq(organizations.id, membershipPlans.organizationId))
    .where(and(eq(membershipPlans.organizationId, organizationId), inArray(membershipPlans.id, input.planIds)))
    .orderBy(membershipPlans.name, membershipPlans.id));
  const today = plans[0]?.today;
  if (today === undefined || plans.length !== input.planIds.length) throw new CustomerDomainError('NOT_FOUND');
  if (input.endsOn !== null && input.endsOn < today) invalidRequest();
  const refused = plans.filter(({ price }) => offerPrice(minorUnits(price), input) === null);
  if (refused.length > 0) {
    throw new CustomerDomainError('OFFER_PRICE_INVALID', undefined, { planNames: refused.map(({ name }) => name) });
  }
  return plans.map(({ name }) => name);
}

const chosenPlans = (planIds: readonly string[]) =>
  sql`unnest(ARRAY[${sql.join(planIds.map((planId) => sql`${planId}::uuid`), sql`, `)}]) AS chosen(plan_id)`;

@Injectable()
export class OffersService {
  constructor(
    private readonly database: DatabaseService,
    private readonly credentialGate: CredentialGateService,
    private readonly rbacRollout: RbacRolloutState,
  ) {}

  async list(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    input: () => { siteId: string | undefined; page: Pagination },
    budget: IdentityReadBudget,
  ): Promise<OfferPage> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { siteId, page: { limit, offset } } = input();
        return readCustomerScope(tx, user, {
          organizationHeader, resource: 'membership-plans', permission: 'plans.read', rbacRollout: this.rbacRollout,
        }, async (tx, scope) => {
          const everyState = scope.role === 'owner';
          if (!everyState && (siteId === undefined || !scope.siteIds.includes(siteId))) {
            throw new CustomerDomainError('FORBIDDEN', 'site_denied');
          }
          await reserveReadStatement(tx, budget);
          const rows = await runObservedDatabaseTransaction('offers_list', async () => tx.execute<OfferListRow>(sql`
            SELECT ${offerColumns}, offer.state, plans.plans
              ${everyState ? sql`, result.uses, result.collected_minor::text AS "collectedMinor"` : sql``}
            FROM (
              SELECT * FROM (
                SELECT offer.id, offer.organization_id, offer.name, offer.audience, offer.reduction, offer.amount_minor,
                  offer.percent_off, offer.starts_on, offer.ends_on, offer.created_at, ${offerState(sql`clock.today`)} AS state
                FROM app.offers AS offer CROSS JOIN (${calendar(scope.organizationId, siteId)}) AS clock
                WHERE offer.organization_id = ${scope.organizationId}
              ) AS offer
              WHERE ${everyState ? sql`true` : sql`offer.state = 'active'`}
              ORDER BY ${pageOrder}
              LIMIT ${limit + 1} OFFSET ${offset}
            ) AS offer
            CROSS JOIN LATERAL (
              SELECT COALESCE(jsonb_agg(jsonb_build_object(
                'id', plan.id, 'name', plan.name, 'isActive', plan.is_active, 'price', plan.price::text
              ) ORDER BY plan.name, plan.id), '[]'::jsonb) AS plans
              FROM app.offer_plans AS chosen
              JOIN app.membership_plans AS plan
                ON plan.organization_id = chosen.organization_id AND plan.id = chosen.membership_plan_id
              WHERE chosen.organization_id = offer.organization_id AND chosen.offer_id = offer.id
            ) AS plans
            ${everyState ? sql`CROSS JOIN ${offerResult}` : sql``}
            ORDER BY ${pageOrder}
          `));
          return { items: rows.slice(0, limit).map(toOffer), limit, offset, hasMore: rows.length > limit };
        });
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  create(user: AuthenticatedUser, organizationHeader: unknown, body: unknown): Promise<{ id: string }> {
    return this.write(user, organizationHeader, () => offerInput(body), async (tx, organizationId, input) => {
      const planNames = await checkedPlanNames(tx, organizationId, input);
      const id = randomUUID();
      await runObservedDatabaseTransaction('offer_save', async () => tx.execute(sql`
        WITH saved AS (
          INSERT INTO app.offers (
            id, organization_id, name, audience, reduction, amount_minor, percent_off, starts_on, ends_on
          ) VALUES (
            ${id}, ${organizationId}, ${input.name}, ${input.audience}, ${input.reduction},
            ${input.amountMinor?.toString() ?? null}, ${input.percentOff}, ${input.startsOn}, ${input.endsOn}
          )
        )
        INSERT INTO app.offer_plans (organization_id, offer_id, membership_plan_id)
        SELECT ${organizationId}::uuid, ${id}::uuid, chosen.plan_id FROM ${chosenPlans(input.planIds)}
      `));
      await recordOfferChange(tx, user, 'offer.created', { id, organizationId, name: input.name },
        historyChanges(null, recordedTerms(input, planNames)));
      return { id };
    });
  }

  update(user: AuthenticatedUser, organizationHeader: unknown, rawOfferId: unknown, body: unknown): Promise<void> {
    const parse = () => ({ offerId: uuid(rawOfferId), input: offerInput(body) });
    return this.write(user, organizationHeader, parse, async (tx, organizationId, { offerId, input }) => {
      const previous = await readOffer(tx, organizationId, offerId);
      if (previous.state === 'ended') throw new CustomerDomainError('BUSINESS_CONFLICT');
      const planNames = await checkedPlanNames(tx, organizationId, input);
      await runObservedDatabaseTransaction('offer_save', async () => tx.execute(sql`
        WITH saved AS (
          UPDATE app.offers SET
            name = ${input.name}, audience = ${input.audience}, reduction = ${input.reduction},
            amount_minor = ${input.amountMinor?.toString() ?? null}, percent_off = ${input.percentOff},
            starts_on = ${input.startsOn}, ends_on = ${input.endsOn}
          WHERE organization_id = ${organizationId} AND id = ${offerId}
        ), removed AS (
          DELETE FROM app.offer_plans AS plan
          WHERE plan.organization_id = ${organizationId} AND plan.offer_id = ${offerId}
            AND NOT EXISTS (SELECT 1 FROM ${chosenPlans(input.planIds)} WHERE chosen.plan_id = plan.membership_plan_id)
        )
        INSERT INTO app.offer_plans (organization_id, offer_id, membership_plan_id)
        SELECT ${organizationId}::uuid, ${offerId}::uuid, chosen.plan_id FROM ${chosenPlans(input.planIds)}
        ON CONFLICT DO NOTHING
      `));
      const before = { ...previous, amountMinor: previous.amountMinor === null ? null : BigInt(previous.amountMinor) };
      const changes = historyChanges(recordedTerms(before, previous.planNames), recordedTerms(input, planNames));
      if (Object.keys(changes).length > 0) {
        await recordOfferChange(tx, user, 'offer.updated', { id: offerId, organizationId, name: input.name }, changes);
      }
    });
  }

  changeState(user: AuthenticatedUser, organizationHeader: unknown, rawOfferId: unknown, body: unknown): Promise<void> {
    const parse = () => ({ offerId: uuid(rawOfferId), state: offerStateInput(body) });
    return this.write(user, organizationHeader, parse, async (tx, organizationId, { offerId, state }) => {
      const offer = await readOffer(tx, organizationId, offerId);
      if (offer.state === state) return;
      if (offer.state === 'ended') throw new CustomerDomainError('BUSINESS_CONFLICT');
      const starting = state === 'active';
      await runObservedDatabaseTransaction('offer_state_save', async () => tx.update(offers)
        .set(starting ? { startsOn: offer.today } : { stoppedAt: sql`now()` })
        .where(and(eq(offers.organizationId, organizationId), eq(offers.id, offerId))));
      await recordOfferChange(tx, user, starting ? 'offer.started' : 'offer.stopped', { ...offer, organizationId },
        starting ? historyChanges({ startsOn: offer.startsOn }, { startsOn: offer.today }) : {});
    });
  }

  remove(user: AuthenticatedUser, organizationHeader: unknown, rawOfferId: unknown): Promise<void> {
    return this.write(user, organizationHeader, () => uuid(rawOfferId), async (tx, organizationId, offerId) => {
      const [removed] = await runObservedDatabaseTransaction('offer_delete', async () => tx.delete(offers)
        .where(and(eq(offers.organizationId, organizationId), eq(offers.id, offerId)))
        .returning({ id: offers.id, name: offers.name }));
      if (!removed) throw new CustomerDomainError('NOT_FOUND');
      await recordOfferChange(tx, user, 'offer.deleted', { ...removed, organizationId }, {});
    });
  }

  private async write<Input, Result>(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    parse: () => Input,
    work: (tx: DatabaseTransaction, organizationId: string, input: Input) => Promise<Result>,
  ): Promise<Result> {
    const deferred = deferredInput(parse);
    try {
      return await withCustomerWrite(
        this.database, user, { organizationHeader, resource: 'membership-plans' },
        (tx, scope) => work(tx, scope.organizationId, deferred.value()), deferred.validate,
      );
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
