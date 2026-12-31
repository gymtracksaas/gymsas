BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.organizations,app.sites,app.customers,app.membership_periods,app.payments,
  app.member_insurance_periods,app.member_fee_payments IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE private.organization_receipt_counters (
  organization_id uuid PRIMARY KEY REFERENCES app.organizations(id) ON DELETE RESTRICT,
  next_number bigint NOT NULL CHECK (next_number >= 100)
);
ALTER TABLE private.organization_receipt_counters OWNER TO postgres;
ALTER TABLE private.organization_receipt_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.organization_receipt_counters FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.organization_receipt_counters FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;

CREATE TABLE app.payment_receipts (
  organization_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  receipt_number bigint NOT NULL CHECK (receipt_number >= 100),
  member_id uuid NOT NULL,
  member_name text NOT NULL,
  member_first_name text,
  member_last_name text,
  member_code integer NOT NULL,
  gym_name text NOT NULL,
  collected_site_id uuid NOT NULL,
  site_name text NOT NULL,
  collector_name text NOT NULL,
  source_period_id uuid,
  plan_name text,
  period_start date,
  period_end date,
  membership_free boolean NOT NULL DEFAULT false,
  names_copied_on date,
  CONSTRAINT payment_receipts_pkey PRIMARY KEY (organization_id,payment_id),
  CONSTRAINT payment_receipts_org_number_key UNIQUE (organization_id,receipt_number),
  CONSTRAINT payment_receipts_payment_fkey FOREIGN KEY (organization_id,payment_id) REFERENCES app.payments (organization_id,id) ON DELETE RESTRICT,
  CONSTRAINT payment_receipts_member_fkey FOREIGN KEY (organization_id,member_id) REFERENCES app.customers (organization_id,id) ON DELETE RESTRICT,
  CONSTRAINT payment_receipts_site_fkey FOREIGN KEY (organization_id,collected_site_id) REFERENCES app.sites (organization_id,id) ON DELETE RESTRICT,
  CONSTRAINT payment_receipts_period_fkey FOREIGN KEY (organization_id,source_period_id) REFERENCES app.membership_periods (organization_id,id) ON DELETE RESTRICT,
  CONSTRAINT payment_receipts_period_terms_check CHECK (
    (source_period_id IS NULL AND plan_name IS NULL AND period_start IS NULL AND period_end IS NULL AND NOT membership_free)
    OR (source_period_id IS NOT NULL AND plan_name IS NOT NULL AND period_start IS NOT NULL AND period_end IS NOT NULL AND period_end >= period_start))
);
CREATE INDEX payment_receipts_member_idx ON app.payment_receipts (organization_id,member_id,receipt_number DESC);

ALTER TABLE app.payment_receipts OWNER TO postgres;
ALTER TABLE app.payment_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.payment_receipts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.payment_receipts FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT SELECT (organization_id,payment_id,receipt_number,member_id,member_name,member_first_name,member_last_name,
  member_code,gym_name,collected_site_id,site_name,collector_name,source_period_id,plan_name,period_start,period_end,membership_free,names_copied_on)
  ON app.payment_receipts TO gymtrack_runtime;
CREATE POLICY credential_gate_business_access ON app.payment_receipts AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY payment_receipts_visible_select ON app.payment_receipts FOR SELECT TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR (EXISTS (SELECT 1 FROM app.customers member WHERE member.organization_id=payment_receipts.organization_id AND member.id=payment_receipts.member_id)
      AND (collected_site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
        OR collected_site_id = ANY ((SELECT private.actor_permission_site_ids('{payments.collect,payments.read}'::text[]))::uuid[]))));

CREATE TEMP TABLE receipt_name_history ON COMMIT DROP AS
SELECT organization_id,resource_id,event_type,resource_type,created_at,id,
  NULLIF(metadata->'changes'->'name'->>'from','') AS original_name
FROM private.audit_events WHERE metadata->'changes' ? 'name'
  AND resource_type IN ('organization','site','membership_plan')
  AND NULLIF(metadata->'changes'->'name'->>'from','') IS NOT NULL;
CREATE INDEX receipt_name_history_lookup ON receipt_name_history(organization_id,resource_id,created_at,id);

INSERT INTO app.payment_receipts (organization_id,payment_id,receipt_number,member_id,member_name,member_first_name,member_last_name,
  member_code,gym_name,collected_site_id,site_name,collector_name,source_period_id,plan_name,period_start,period_end,membership_free,names_copied_on)
SELECT payment.organization_id,payment.id,
  99 + row_number() OVER (PARTITION BY payment.organization_id ORDER BY payment.recorded_at,payment.id),
  member.id,
  CASE WHEN sold_name.changed IS NULL THEN member.full_name
    WHEN sold_name.first_name<>'' AND sold_name.last_name<>'' THEN concat_ws(' ',sold_name.first_name,sold_name.last_name)
    ELSE COALESCE(sold_name.full_name,member.full_name) END,
  CASE WHEN sold_name.changed IS NULL THEN member.first_name
    WHEN sold_name.first_name<>'' AND sold_name.last_name<>'' THEN sold_name.first_name END,
  CASE WHEN sold_name.changed IS NULL THEN member.last_name
    WHEN sold_name.first_name<>'' AND sold_name.last_name<>'' THEN sold_name.last_name END,
  member.member_code,COALESCE(gym_change.original_name,gym.name),
  site.id,COALESCE(site_change.original_name,site.name),
  COALESCE(NULLIF(btrim(collector.display_name),''),CASE WHEN collector.role='owner' THEN 'Propriétaire' WHEN collector.role='manager' THEN 'Gestionnaire' WHEN collector.id IS NOT NULL THEN 'Assistant' ELSE 'Auteur inconnu' END),
  period.id,CASE WHEN period.id IS NOT NULL THEN COALESCE(plan_change.original_name,line.label,plan.name,'Abonnement') END,
  COALESCE(sold.before_starts_on,period.starts_on),COALESCE(sold.before_ends_on_exclusive,period.ends_on_exclusive)-1,COALESCE(period.price_minor=0,false),CURRENT_DATE
FROM app.payments payment
JOIN app.organizations gym ON gym.id=payment.organization_id
JOIN app.sites site ON site.organization_id=payment.organization_id AND site.id=payment.collected_site_id
LEFT JOIN app.member_insurance_periods insurance ON insurance.organization_id=payment.organization_id AND insurance.payment_id=payment.id
LEFT JOIN LATERAL (SELECT f.source_period_id FROM app.member_fee_payments f WHERE f.organization_id=payment.organization_id
  AND f.payment_id=payment.id AND f.source_period_id IS NOT NULL ORDER BY f.payment_position LIMIT 1) fee ON true
LEFT JOIN app.membership_periods period ON period.organization_id=payment.organization_id
  AND period.id=COALESCE(payment.membership_period_id,insurance.source_period_id,fee.source_period_id)
LEFT JOIN LATERAL (SELECT moved.before_starts_on,moved.before_ends_on_exclusive FROM app.site_closure_extension_periods moved
  JOIN app.site_closure_extensions extension ON extension.organization_id=moved.organization_id AND extension.id=moved.extension_id
  WHERE moved.organization_id=period.organization_id AND moved.period_id=period.id AND extension.created_at>payment.recorded_at
  ORDER BY extension.created_at,extension.id LIMIT 1) sold ON true
JOIN app.customers member ON member.organization_id=payment.organization_id AND member.id=COALESCE(payment.customer_id,period.customer_id)
LEFT JOIN app.memberships membership ON membership.organization_id=period.organization_id AND membership.id=period.membership_id
LEFT JOIN app.membership_plans plan ON plan.organization_id=membership.organization_id AND plan.id=membership.membership_plan_id
LEFT JOIN app.payment_lines line ON line.organization_id=payment.organization_id AND line.payment_id=payment.id AND line.kind='membership'
LEFT JOIN LATERAL (SELECT staff.id,staff.display_name,staff.role FROM app.staff_memberships staff WHERE staff.organization_id=payment.organization_id
  AND staff.auth_user_id=payment.recorded_by_auth_user_id ORDER BY (staff.revoked_at IS NULL) DESC,staff.created_at DESC,staff.id DESC LIMIT 1) collector ON true
LEFT JOIN LATERAL (
  SELECT true AS changed,
    (array_agg(NULLIF(btrim(change.names->'fullName'->>'from'),'') ORDER BY change.created_at,change.id)
      FILTER (WHERE change.names ? 'fullName'))[1] AS full_name,
    CASE WHEN bool_or(change.names ? 'firstName' AND NOT change.replaced)
      THEN (array_agg(btrim(change.names->'firstName'->>'from') ORDER BY change.created_at,change.id)
        FILTER (WHERE change.names ? 'firstName' AND NOT change.replaced))[1]
      WHEN NOT bool_or(change.replaced) THEN member.first_name END AS first_name,
    CASE WHEN bool_or(change.names ? 'lastName' AND NOT change.replaced)
      THEN (array_agg(btrim(change.names->'lastName'->>'from') ORDER BY change.created_at,change.id)
        FILTER (WHERE change.names ? 'lastName' AND NOT change.replaced))[1]
      WHEN NOT bool_or(change.replaced) THEN member.last_name END AS last_name
  FROM (SELECT event.created_at,event.id,personal.personal_values AS names,
      bool_or(personal.personal_values ? 'fullName') OVER (ORDER BY event.created_at,event.id) AS replaced
    FROM private.audit_events event
    JOIN private.audit_event_personal_values personal ON personal.event_id=event.id
    WHERE event.organization_id=payment.organization_id AND event.member_id=member.id
      AND event.history_category='member' AND event.event_type='member.updated' AND event.created_at > payment.recorded_at
      AND personal.personal_values ?| ARRAY['fullName','firstName','lastName']) change
  HAVING count(*)>0) sold_name ON true
LEFT JOIN LATERAL (SELECT event.original_name FROM receipt_name_history event WHERE event.organization_id=payment.organization_id
  AND event.resource_id=gym.id AND event.event_type='settings.organization_updated' AND event.created_at>payment.recorded_at
  ORDER BY event.created_at,event.id LIMIT 1) gym_change ON true
LEFT JOIN LATERAL (SELECT event.original_name FROM receipt_name_history event WHERE event.organization_id=payment.organization_id
  AND event.resource_id=site.id AND event.resource_type='site' AND event.created_at>payment.recorded_at
  ORDER BY event.created_at,event.id LIMIT 1) site_change ON true
LEFT JOIN LATERAL (SELECT event.original_name FROM receipt_name_history event WHERE event.organization_id=payment.organization_id
  AND event.resource_id=plan.id AND event.event_type='membership_plan.updated' AND event.created_at>payment.recorded_at
  ORDER BY event.created_at,event.id LIMIT 1) plan_change ON true;

DO $$
BEGIN
  IF (SELECT count(*) FROM app.payment_receipts) <> (SELECT count(*) FROM app.payments) THEN
    RAISE EXCEPTION 'receipt backfill must cover every payment' USING ERRCODE='23514';
  END IF;
END;
$$;
INSERT INTO private.organization_receipt_counters(organization_id,next_number)
SELECT organization_id,max(receipt_number)+1 FROM app.payment_receipts GROUP BY organization_id;

CREATE FUNCTION private.assign_payment_receipts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  WITH counted AS (
    SELECT organization_id,count(*) AS quantity FROM new_payments GROUP BY organization_id
  ), allocated AS (
    INSERT INTO private.organization_receipt_counters AS counter (organization_id,next_number)
    SELECT organization_id,100+quantity FROM counted ORDER BY organization_id
    ON CONFLICT (organization_id) DO UPDATE SET next_number=counter.next_number+EXCLUDED.next_number-100
    RETURNING organization_id,next_number
  ), numbered AS (
    SELECT p.*, allocated.next_number-counted.quantity+row_number() OVER (
      PARTITION BY p.organization_id ORDER BY p.recorded_at,p.id)-1 AS receipt_number
    FROM new_payments p JOIN counted ON counted.organization_id=p.organization_id
    JOIN allocated ON allocated.organization_id=p.organization_id
  )
  INSERT INTO app.payment_receipts(organization_id,payment_id,receipt_number,member_id,member_name,member_first_name,member_last_name,
    member_code,gym_name,collected_site_id,site_name,collector_name,source_period_id,plan_name,period_start,period_end,membership_free)
  SELECT payment.organization_id,payment.id,payment.receipt_number,member.id,member.full_name,member.first_name,member.last_name,
    member.member_code,gym.name,site.id,site.name,COALESCE(NULLIF(btrim(collector.display_name),''),CASE WHEN collector.role='owner' THEN 'Propriétaire' WHEN collector.role='manager' THEN 'Gestionnaire' WHEN collector.id IS NOT NULL THEN 'Assistant' ELSE 'Auteur inconnu' END),
    period.id,CASE WHEN period.id IS NOT NULL THEN COALESCE(plan.name,'Abonnement') END,period.starts_on,period.ends_on_exclusive-1,COALESCE(period.price_minor=0,false)
  FROM numbered payment
  JOIN app.organizations gym ON gym.id=payment.organization_id
  JOIN app.sites site ON site.organization_id=payment.organization_id AND site.id=payment.collected_site_id
  LEFT JOIN app.membership_periods period ON period.organization_id=payment.organization_id AND period.id=payment.membership_period_id
  JOIN app.customers member ON member.organization_id=payment.organization_id AND member.id=COALESCE(payment.customer_id,period.customer_id)
  LEFT JOIN app.memberships membership ON membership.organization_id=period.organization_id AND membership.id=period.membership_id
  LEFT JOIN app.membership_plans plan ON plan.organization_id=membership.organization_id AND plan.id=membership.membership_plan_id
  LEFT JOIN LATERAL (SELECT staff.id,staff.display_name,staff.role FROM app.staff_memberships staff WHERE staff.organization_id=payment.organization_id
    AND staff.auth_user_id=payment.recorded_by_auth_user_id ORDER BY (staff.revoked_at IS NULL) DESC,staff.created_at DESC,staff.id DESC LIMIT 1) collector ON true;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.assign_payment_receipts() FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
CREATE TRIGGER assign_payment_receipts AFTER INSERT ON app.payments
  REFERENCING NEW TABLE AS new_payments FOR EACH STATEMENT EXECUTE FUNCTION private.assign_payment_receipts();

CREATE FUNCTION private.guard_payment_receipt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND current_user = 'postgres' AND OLD.source_period_id IS NULL AND OLD.names_copied_on IS NULL
    AND NEW.source_period_id IS NOT NULL AND
    (to_jsonb(OLD)-ARRAY['source_period_id','plan_name','period_start','period_end','membership_free']) =
    (to_jsonb(NEW)-ARRAY['source_period_id','plan_name','period_start','period_end','membership_free'])
  THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'receipt number and snapshot are immutable' USING ERRCODE='23514';
END;
$$;
REVOKE ALL ON FUNCTION private.guard_payment_receipt() FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
CREATE TRIGGER payment_receipts_immutable BEFORE UPDATE OR DELETE ON app.payment_receipts
  FOR EACH ROW EXECUTE FUNCTION private.guard_payment_receipt();

CREATE FUNCTION private.attach_receipt_period() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.source_period_id IS NOT NULL THEN
    UPDATE app.payment_receipts receipt SET source_period_id=period.id,
      plan_name=COALESCE(plan.name,'Abonnement'),period_start=period.starts_on,period_end=period.ends_on_exclusive-1,membership_free=period.price_minor=0
    FROM app.membership_periods period
    JOIN app.memberships membership ON membership.organization_id=period.organization_id AND membership.id=period.membership_id
    JOIN app.membership_plans plan ON plan.organization_id=membership.organization_id AND plan.id=membership.membership_plan_id
    WHERE receipt.organization_id=NEW.organization_id AND receipt.payment_id=NEW.payment_id
      AND receipt.source_period_id IS NULL AND receipt.names_copied_on IS NULL
      AND period.organization_id=NEW.organization_id AND period.id=NEW.source_period_id AND period.customer_id=receipt.member_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.attach_receipt_period() FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
CREATE TRIGGER attach_insurance_receipt_period AFTER INSERT ON app.member_insurance_periods FOR EACH ROW EXECUTE FUNCTION private.attach_receipt_period();
CREATE TRIGGER attach_fee_receipt_period AFTER INSERT ON app.member_fee_payments FOR EACH ROW EXECUTE FUNCTION private.attach_receipt_period();

COMMIT;
