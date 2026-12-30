BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX payment_receipts_source_idx ON app.payment_receipts (organization_id,source_period_id) WHERE source_period_id IS NOT NULL;

ALTER POLICY payment_receipts_visible_select ON app.payment_receipts
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR (EXISTS (SELECT 1 FROM app.customers member WHERE member.organization_id=payment_receipts.organization_id AND member.id=payment_receipts.member_id)
      AND (collected_site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
        OR collected_site_id = ANY ((SELECT private.actor_permission_site_ids('{payments.collect,payments.read}'::text[]))::uuid[])
        OR EXISTS (SELECT 1 FROM app.payments payment WHERE payment.organization_id=payment_receipts.organization_id
          AND payment.id=payment_receipts.payment_id AND payment.recorded_by_auth_user_id =
            NULLIF((SELECT current_setting('gymtrack.auth_user_id',true)),'')::uuid))));

COMMIT;
