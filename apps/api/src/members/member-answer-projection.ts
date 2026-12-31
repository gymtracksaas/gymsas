import { sql } from 'drizzle-orm';
import { customers } from '../database/schema/customers.schema.js';

export type LastMemberAnswer = {
  answer: 'will_pay' | 'returns_soon' | 'not_returning';
  actorName: string;
  createdAt: string;
};
export function lastMemberAnswer() {
  return sql<LastMemberAnswer | null>`(
    SELECT jsonb_build_object('answer',a.answer,'actorName',CASE WHEN a.actor_name='Personnel' THEN a.actor_name||' · '||right(a.actor_auth_user_id::text,6) ELSE a.actor_name END,'createdAt',a.created_at::text)
    FROM app.member_answers a WHERE a.organization_id=${customers.organizationId} AND a.customer_id=${customers.id}
    ORDER BY a.created_at DESC,a.id DESC LIMIT 1
  )`;
}

export function memberAnswerPriority() {
  return sql`COALESCE((
    SELECT a.answer='returns_soon' AND NOT EXISTS (
      SELECT 1 FROM app.membership_periods p
      WHERE p.organization_id=a.organization_id AND p.customer_id=a.customer_id AND p.site_id=a.site_id
        AND p.created_at>a.created_at AND p.origin='unpaid'
    )
    FROM app.member_answers a WHERE a.organization_id=${customers.organizationId} AND a.customer_id=${customers.id}
    ORDER BY a.created_at DESC,a.id DESC LIMIT 1
  ),false)`;
}
