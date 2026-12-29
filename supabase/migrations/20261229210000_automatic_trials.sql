BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.approval_trials (
  organization_id uuid PRIMARY KEY REFERENCES app.organizations(id),
  operation_id uuid UNIQUE NOT NULL,
  owner_id uuid NOT NULL,
  subscription_id uuid UNIQUE REFERENCES app.gym_subscriptions(id) DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE private.approval_trials ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.approval_trials FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.approval_trials FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.activate_approval_trial() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  trial_id uuid;
  deadline timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO private.approval_trials (organization_id, operation_id, owner_id)
    SELECT NEW.organization_id, NEW.operation_id, NEW.auth_user_id
    FROM private.provisioning_operations p
    WHERE p.id = NEW.operation_id AND p.organization_id = NEW.organization_id AND p.application_id IS NOT NULL
      AND p.auth_user_id = NEW.auth_user_id
    ON CONFLICT (organization_id) DO NOTHING;
  ELSIF OLD.state = 'change_required' AND NEW.state = 'completed'
    AND OLD.mutation_status = 'auth_updated'
    AND NEW.auth_user_id = nullif(current_setting('gymtrack.auth_user_id', true), '')::uuid THEN
    SELECT gen_random_uuid(), ((NEW.completed_at AT TIME ZONE o.timezone) + interval '14 days') AT TIME ZONE o.timezone
    INTO trial_id, deadline
    FROM private.approval_trials t JOIN app.organizations o ON o.id = t.organization_id
    WHERE t.organization_id = NEW.organization_id AND t.operation_id = NEW.operation_id
      AND t.owner_id = NEW.auth_user_id AND t.subscription_id IS NULL
      AND EXISTS (SELECT FROM app.staff_memberships m WHERE m.organization_id = t.organization_id
        AND m.role = 'owner' AND m.auth_user_id = t.owner_id AND m.revoked_at IS NULL)
      AND NOT EXISTS (SELECT FROM app.gym_subscriptions s WHERE s.organization_id = t.organization_id AND s.cancelled_at IS NULL)
    FOR UPDATE OF t;
    IF FOUND THEN
      UPDATE private.approval_trials SET subscription_id = trial_id WHERE organization_id = NEW.organization_id;
      INSERT INTO app.gym_subscriptions (id, organization_id, plan_name, member_limit, is_trial, starts_at, ends_at, base_ends_at)
      VALUES (trial_id, NEW.organization_id, 'Essai GymTrack', 300, true, NEW.completed_at, deadline, deadline);
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.activate_approval_trial() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE TRIGGER activate_approval_trial AFTER INSERT OR UPDATE OF state ON private.credential_gates
FOR EACH ROW EXECUTE FUNCTION private.activate_approval_trial();

CREATE INDEX trial_payment_dates ON private.gym_subscription_payments(subscription_id, paid_on)
  WHERE cancelled_at IS NULL;
CREATE FUNCTION private.convert_approval_trial() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT FROM private.approval_trials WHERE subscription_id = NEW.subscription_id) THEN
    UPDATE app.gym_subscriptions SET is_trial = NOT EXISTS (
      SELECT FROM private.gym_subscription_payments p WHERE p.subscription_id = NEW.subscription_id AND p.cancelled_at IS NULL
    ) WHERE id = NEW.subscription_id AND organization_id = NEW.organization_id;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.convert_approval_trial() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE TRIGGER convert_approval_trial AFTER INSERT OR UPDATE OF cancelled_at ON private.gym_subscription_payments
FOR EACH ROW EXECUTE FUNCTION private.convert_approval_trial();

CREATE TABLE private.trial_alerts (
  subscription_id uuid NOT NULL REFERENCES app.gym_subscriptions(id),
  deadline timestamptz NOT NULL,
  milestone integer NOT NULL CHECK (milestone IN (5,2,0)),
  due_at timestamptz NOT NULL,
  PRIMARY KEY (subscription_id, milestone)
);
ALTER TABLE private.trial_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.trial_alerts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.trial_alerts FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE INDEX trial_alerts_due ON private.trial_alerts(due_at, subscription_id);
CREATE FUNCTION private.schedule_trial_alerts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM private.approval_trials WHERE subscription_id = NEW.id) THEN RETURN NEW; END IF;
  DELETE FROM private.trial_alerts WHERE subscription_id = NEW.id;
  IF NEW.is_trial AND NEW.cancelled_at IS NULL THEN
    INSERT INTO private.trial_alerts (subscription_id, deadline, milestone, due_at)
    SELECT NEW.id, NEW.ends_at, d, CASE WHEN d = 0 THEN NEW.ends_at
      ELSE ((NEW.ends_at AT TIME ZONE o.timezone) - make_interval(days => d)) AT TIME ZONE o.timezone END
    FROM app.organizations o CROSS JOIN unnest(ARRAY[5,2,0]) d WHERE o.id = NEW.organization_id;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.schedule_trial_alerts() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE TRIGGER schedule_trial_alerts AFTER INSERT OR UPDATE OF ends_at, is_trial, cancelled_at ON app.gym_subscriptions
FOR EACH ROW EXECUTE FUNCTION private.schedule_trial_alerts();

CREATE FUNCTION private.deliver_trial_alerts() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  item record;
  event_id text;
  processed integer := 0;
BEGIN
  FOR item IN
    SELECT a.*, s.organization_id, o.name, o.timezone FROM private.trial_alerts a
    JOIN app.gym_subscriptions s ON s.id = a.subscription_id
    JOIN app.organizations o ON o.id = s.organization_id
    WHERE a.due_at <= statement_timestamp() AND s.is_trial AND s.cancelled_at IS NULL AND s.ends_at = a.deadline
    ORDER BY a.due_at, a.subscription_id LIMIT 100 FOR UPDATE OF s, a SKIP LOCKED
  LOOP
    event_id := 'trial:' || item.subscription_id || ':' || extract(epoch FROM item.deadline) || ':' || item.milestone;
    INSERT INTO app.staff_notifications (organization_id, staff_membership_id, event_key, message, link)
    SELECT item.organization_id, m.id, event_id,
      CASE WHEN item.milestone = 0 THEN 'Votre essai est terminé. Contactez GymTrack pour renouveler. Votre accès reste ouvert.'
        ELSE 'Fin de votre essai GymTrack le ' || to_char(item.deadline AT TIME ZONE item.timezone, 'DD/MM/YYYY')
          || '. Consultez votre abonnement pour renouveler.' END,
      '/dashboard/subscription?organization=' || item.organization_id
    FROM app.staff_memberships m WHERE m.organization_id = item.organization_id AND m.role = 'owner' AND m.revoked_at IS NULL
    ON CONFLICT ON CONSTRAINT staff_notifications_event_key DO NOTHING;
    IF item.milestone = 0 THEN
      INSERT INTO private.platform_notifications (auth_user_id, event_key, message, link)
      SELECT auth_user_id, event_id, 'Essai terminé pour ' || left(item.name, 150) || '.', '/admin/organizations/' || item.organization_id
      FROM private.platform_admins WHERE revoked_at IS NULL
      ON CONFLICT ON CONSTRAINT platform_notifications_event_key DO NOTHING;
    END IF;
    DELETE FROM private.trial_alerts WHERE subscription_id = item.subscription_id AND milestone = item.milestone;
    processed := processed + 1;
  END LOOP;
  RETURN processed;
END
$$;
REVOKE ALL ON FUNCTION private.deliver_trial_alerts() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.deliver_trial_alerts() TO gymtrack_archive;

CREATE FUNCTION private.trial_conversion(p_id uuid) RETURNS date
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT min(p.paid_on) FROM private.gym_subscription_payments p
  WHERE p.subscription_id = p_id AND p.cancelled_at IS NULL
    AND (SELECT private.actor_is_platform_admin()) AND (SELECT private.credential_gate_allows_business_access())
    AND EXISTS (SELECT FROM private.approval_trials WHERE subscription_id = p_id)
$$;
REVOKE ALL ON FUNCTION private.trial_conversion(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.trial_conversion(uuid) TO gymtrack_runtime;
COMMIT;
