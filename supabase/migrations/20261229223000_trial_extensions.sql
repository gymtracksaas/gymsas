BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE private.gym_subscription_extensions
  ADD COLUMN trial_previous timestamptz,
  ADD COLUMN trial_deadline timestamptz,
  ADD CONSTRAINT trial_extension_bounds CHECK (
    (trial_previous IS NULL AND trial_deadline IS NULL) OR
    (trial_previous IS NOT NULL AND trial_deadline IS NOT NULL AND trial_deadline > trial_previous AND days BETWEEN 1 AND 30)
  );
GRANT SELECT (trial_previous, trial_deadline), INSERT (trial_previous, trial_deadline)
  ON private.gym_subscription_extensions TO gymtrack_runtime;
CREATE INDEX demo_requests_similar_email ON private.demo_requests (lower(email), submitted_at DESC, id DESC);
CREATE INDEX demo_requests_similar_phone ON private.demo_requests (phone, submitted_at DESC, id DESC);
CREATE INDEX demo_requests_similar_name ON private.demo_requests (regexp_replace(lower(gym_name), '[^[:alnum:]]', '', 'g'), submitted_at DESC, id DESC);
CREATE INDEX organizations_similar_email ON app.organizations (lower(email), created_at DESC, id DESC);
CREATE INDEX organizations_similar_phone ON app.organizations (phone, created_at DESC, id DESC);
CREATE INDEX organizations_similar_name ON app.organizations (regexp_replace(lower(name), '[^[:alnum:]]', '', 'g'), created_at DESC, id DESC);
COMMIT;
