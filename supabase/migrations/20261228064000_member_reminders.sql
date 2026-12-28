BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.customers, app.memberships, app.membership_periods
  IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE app.member_reminders (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  period_id uuid,
  kind text NOT NULL,
  language text NOT NULL,
  subject_date date NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  sent_by_auth_user_id uuid NOT NULL,
  sent_by_name text,
  CONSTRAINT member_reminders_pkey PRIMARY KEY (id),
  CONSTRAINT member_reminders_kind_check CHECK (kind IN ('expiring', 'expired', 'overdue')),
  CONSTRAINT member_reminders_language_check CHECK (language IN ('fr', 'darija', 'en')),
  CONSTRAINT member_reminders_overdue_period_check CHECK (kind <> 'overdue' OR period_id IS NOT NULL),
  CONSTRAINT member_reminders_sent_by_name_check
    CHECK (sent_by_name IS NULL OR char_length(sent_by_name) BETWEEN 1 AND 120),
  CONSTRAINT member_reminders_customer_fkey FOREIGN KEY (organization_id, customer_id)
    REFERENCES app.customers (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT member_reminders_membership_fkey FOREIGN KEY (membership_id)
    REFERENCES app.memberships (id) ON DELETE RESTRICT,
  CONSTRAINT member_reminders_period_fkey FOREIGN KEY (period_id)
    REFERENCES app.membership_periods (id) ON DELETE RESTRICT,
  CONSTRAINT member_reminders_sent_by_fkey FOREIGN KEY (sent_by_auth_user_id)
    REFERENCES auth.users (id) ON DELETE RESTRICT
);

CREATE INDEX member_reminders_customer_idx
  ON app.member_reminders (organization_id, customer_id, sent_at DESC);

ALTER TABLE app.member_reminders OWNER TO postgres;
ALTER TABLE app.member_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.member_reminders FORCE ROW LEVEL SECURITY;

CREATE TRIGGER member_reminders_append_only_trigger
BEFORE UPDATE OR DELETE ON app.member_reminders
FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

REVOKE ALL ON app.member_reminders
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (id, organization_id, customer_id, kind, language, subject_date, sent_at, sent_by_name)
  ON app.member_reminders TO gymtrack_runtime;
GRANT INSERT (
  organization_id, customer_id, membership_id, period_id, kind, language, subject_date,
  sent_by_auth_user_id, sent_by_name
) ON app.member_reminders TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.member_reminders
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY member_reminders_staff_select ON app.member_reminders
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1 FROM app.customers customer
      WHERE customer.organization_id = member_reminders.organization_id
        AND customer.id = member_reminders.customer_id
    )
  );

CREATE POLICY member_reminders_staff_insert ON app.member_reminders
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    sent_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = member_reminders.organization_id
        AND organization.status = 'active'
    )
    AND EXISTS (
      SELECT 1 FROM app.customers customer
      WHERE customer.organization_id = member_reminders.organization_id
        AND customer.id = member_reminders.customer_id
    )
    AND EXISTS (
      SELECT 1 FROM app.memberships membership
      WHERE membership.organization_id = member_reminders.organization_id
        AND membership.customer_id = member_reminders.customer_id
        AND membership.id = member_reminders.membership_id
    )
    AND (
      period_id IS NULL
      OR EXISTS (
        SELECT 1 FROM app.membership_periods period
        WHERE period.organization_id = member_reminders.organization_id
          AND period.membership_id = member_reminders.membership_id
          AND period.id = member_reminders.period_id
      )
    )
  );

COMMIT;
