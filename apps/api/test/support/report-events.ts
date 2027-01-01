import { randomUUID } from 'node:crypto';

import type { CustomerPostgresAdmin } from './customer-test-fixtures.js';
import { customerFixture } from './customer-test-fixtures.js';

const { atlas, atlasOwner } = customerFixture;
const zone = 'Africa/Casablanca';

type Member = { id: string; siteId: string };
type Plan = { id: string; name: string; priceMinor: number };
type Sale = { membershipId: string; periodId: string; priceMinor: number; offer: number; plan: Plan; member: Member };
type Extras = { insurance?: number; fee?: { id: string; name: string; amountMinor: number } };
type Payment = { id: string; siteId: string; amountMinor: number; sale: Sale };

export function reportEvents(admin: CustomerPostgresAdmin) {
  const write = (work: (sql: Parameters<Parameters<CustomerPostgresAdmin['begin']>[1]>[0]) => Promise<unknown>) =>
    admin.begin(async (sql) => {
      await sql`SET LOCAL session_replication_role = replica`;
      await work(sql);
    });
  let code = 5_000;

  return {
    async plan(name: string, priceMinor: number): Promise<Plan> {
      const plan = { id: randomUUID(), name, priceMinor };
      await write((sql) => sql`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
        VALUES(${plan.id},${atlas},${name},1,${priceMinor / 100})`);
      return plan;
    },
    async register(name: string, siteId: string, at: string): Promise<Member> {
      const member = { id: randomUUID(), siteId };
      code += 1;
      await write((sql) => sql`INSERT INTO app.customers(id,organization_id,site_id,full_name,member_code,created_at)
        VALUES(${member.id},${atlas},${siteId},${name},${code},${at}::timestamp AT TIME ZONE ${zone})`);
      return member;
    },
    async sell(member: Member, plan: Plan, at: string, offer?: { id: string; name: string; offMinor: number }): Promise<Sale> {
      const priceMinor = plan.priceMinor - (offer?.offMinor ?? 0);
      const sale = { membershipId: randomUUID(), periodId: randomUUID(), priceMinor, offer: offer?.offMinor ?? 0, plan, member };
      await write(async (sql) => {
        await sql`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,
            price_minor,interval_months,calendar_rule_id,currency,created_at)
          VALUES(${sale.membershipId},${atlas},${member.siteId},${member.id},${plan.id},${at}::timestamp::date,
            ${at}::timestamp::date+30,${priceMinor},1,'calendar_anniversary_v1','MAD',${at}::timestamp AT TIME ZONE ${zone})`;
        await sql`INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,
            ends_on_exclusive,due_date,price_minor,offer_id,offer_name,normal_price_minor,created_at)
          VALUES(${sale.periodId},${atlas},${member.siteId},${member.id},${sale.membershipId},${at}::timestamp::date,
            ${at}::timestamp::date+31,${at}::timestamp::date,${priceMinor},${offer?.id ?? null},${offer?.name ?? null},
            ${offer ? plan.priceMinor : null},${at}::timestamp AT TIME ZONE ${zone})`;
      });
      return sale;
    },
    async pay(sale: Sale, siteId: string, at: string, extras: Extras = {}, receivedMinor?: number): Promise<Payment> {
      const lines: { kind: string; label: string; amount: number; period: string | null }[] = [
        { kind: 'membership', label: sale.plan.name, amount: sale.priceMinor + sale.offer, period: sale.periodId },
      ];
      if (sale.offer) lines.push({ kind: 'discount', label: 'Offre', amount: -sale.offer, period: null });
      if (extras.insurance) lines.push({ kind: 'insurance', label: 'Assurance', amount: extras.insurance, period: null });
      if (extras.fee) lines.push({ kind: 'fee', label: extras.fee.name, amount: extras.fee.amountMinor, period: null });
      const amountMinor = lines.reduce((sum, line) => sum + line.amount, 0);
      const payment = { id: randomUUID(), siteId, amountMinor, sale };
      const held = receivedMinor ?? amountMinor;
      await write(async (sql) => {
        await sql`INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_at,
            recorded_by_auth_user_id,collected_site_id,line_count)
          VALUES(${payment.id},${atlas},${sale.periodId},${amountMinor},${at}::timestamp AT TIME ZONE ${zone},
            ${at}::timestamp AT TIME ZONE ${zone},${atlasOwner},${siteId},${lines.length})`;
        for (const [index, line] of lines.entries()) {
          await sql`INSERT INTO app.payment_lines(organization_id,payment_id,position,kind,label,amount_minor,membership_period_id)
            VALUES(${atlas},${payment.id},${index + 1},${line.kind},${line.label},${line.amount},${line.period})`;
        }
        if (extras.fee) {
          await sql`INSERT INTO app.member_fee_payments(organization_id,customer_id,fee_id,payment_id,payment_position,name,
              quantity,unit_minor,amount_minor,once_only,recorded_at)
            VALUES(${atlas},${sale.member.id},${extras.fee.id},${payment.id},${lines.length},${extras.fee.name},1,
              ${extras.fee.amountMinor},${extras.fee.amountMinor},false,${at}::timestamp AT TIME ZONE ${zone})`;
        }
        if (held > 0) {
          await sql`INSERT INTO app.cash_movements(organization_id,site_id,payment_id,kind,amount_minor,person_auth_user_id,
              recorded_by_auth_user_id,occurred_at)
            VALUES(${atlas},${siteId},${payment.id},'received',${held},${atlasOwner},${atlasOwner},
              ${at}::timestamp AT TIME ZONE ${zone})`;
        }
      });
      return payment;
    },
    cancel(payment: Payment, at: string, undoesMembership = true) {
      return write(async (sql) => {
        await sql`INSERT INTO app.payment_reversals(organization_id,payment_id,reversed_by_auth_user_id,reason,reversed_at,cash_return_tracked)
          VALUES(${atlas},${payment.id},${atlasOwner},'Erreur',${at}::timestamp AT TIME ZONE ${zone},true)`;
        if (!undoesMembership) return;
        await sql`UPDATE app.membership_periods SET status='cancelled',cancelled_at=${at}::timestamp AT TIME ZONE ${zone},
          cancelled_by_auth_user_id=${atlasOwner},cancel_reason='Erreur' WHERE id=${payment.sale.periodId}`;
        await sql`UPDATE app.memberships SET status='cancelled' WHERE id=${payment.sale.membershipId}`;
      });
    },
    replace(previous: Payment, next: Payment, at: string) {
      return write((sql) => sql`INSERT INTO app.payment_replacements(organization_id,payment_id,replaces_payment_id,
          root_payment_id,created_by_auth_user_id,created_at)
        VALUES(${atlas},${next.id},${previous.id},${previous.id},${atlasOwner},${at}::timestamp AT TIME ZONE ${zone})`);
    },
    giveBack(payment: Payment, siteId: string, source: 'drawer' | 'other', at: string) {
      return write((sql) => sql`INSERT INTO app.cash_movements(organization_id,site_id,payment_id,kind,amount_minor,source,
          person_auth_user_id,recorded_by_auth_user_id,occurred_at)
        VALUES(${atlas},${siteId},${payment.id},'returned',${-payment.amountMinor},${source},${atlasOwner},${atlasOwner},
          ${at}::timestamp AT TIME ZONE ${zone})`);
    },
    async move(member: Member, siteId: string, at: string) {
      await write(async (sql) => {
        await sql`INSERT INTO app.member_site_moves(organization_id,customer_id,from_site_id,to_site_id,moved_at,moved_by_auth_user_id)
          VALUES(${atlas},${member.id},${member.siteId},${siteId},${at}::timestamp AT TIME ZONE ${zone},${atlasOwner})`;
        await sql`UPDATE app.customers SET site_id=${siteId} WHERE id=${member.id}`;
        await sql`UPDATE app.memberships SET site_id=${siteId} WHERE customer_id=${member.id}`;
        await sql`UPDATE app.membership_periods SET site_id=${siteId} WHERE customer_id=${member.id}`;
      });
      member.siteId = siteId;
    },
    archive(member: Member, at: string, why: 'automatic' | 'manual' | { reason: string }) {
      const automatic = why === 'automatic';
      return write(async (sql) => {
        const [event] = await sql<{ id: string }[]>`
          INSERT INTO app.member_archive_events(organization_id,customer_id,action,origin,occurred_at,actor_auth_user_id)
          VALUES(${atlas},${member.id},'archived',${automatic ? 'automatic' : 'manual'},${at}::timestamp AT TIME ZONE ${zone},
            ${automatic ? null : atlasOwner}) RETURNING id`;
        await sql`UPDATE app.customers SET archived_at=${at}::timestamp AT TIME ZONE ${zone} WHERE id=${member.id}`;
        if (typeof why !== 'object' || !event) return;
        await sql`INSERT INTO app.member_answers(id,organization_id,customer_id,site_id,actor_auth_user_id,actor_name,answer,
            reason,created_at,archive_requested,running_confirmed,state,archive_event_id)
          VALUES(${randomUUID()},${atlas},${member.id},${member.siteId},${atlasOwner},'Owner','not_returning',${why.reason},
            ${at}::timestamp AT TIME ZONE ${zone},true,true,'departed',${event.id})`;
      });
    },
    bringBack(member: Member, at: string) {
      return write(async (sql) => {
        await sql`INSERT INTO app.member_archive_events(organization_id,customer_id,action,origin,occurred_at,actor_auth_user_id)
          VALUES(${atlas},${member.id},'returned','manual',${at}::timestamp AT TIME ZONE ${zone},${atlasOwner})`;
        await sql`UPDATE app.customers SET archived_at=NULL WHERE id=${member.id}`;
      });
    },
    closeCash(siteId: string, at: string, countedMinor: number, expectedMinor: number) {
      return write((sql) => sql`INSERT INTO app.cash_sessions(organization_id,site_id,person_auth_user_id,opening_minor,opened_at,
          counted_minor,expected_minor,counted_at,closed_at,note)
        VALUES(${atlas},${siteId},${atlasOwner},30000,${at}::timestamp AT TIME ZONE ${zone} - interval '8 hours',
          ${countedMinor},${expectedMinor},${at}::timestamp AT TIME ZONE ${zone},${at}::timestamp AT TIME ZONE ${zone},'Écart constaté')`);
    },
    openSources: () => admin`UPDATE private.report_sources SET available_from='2026-01-01T00:00:00Z'`,
  };
}
