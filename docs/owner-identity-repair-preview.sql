-- Read-only preview for Owner membership identity repair (#615).
--
-- Run this query against the target database BEFORE applying
-- supabase/migrations/20261223014539_repair_owner_membership_identity.sql.
-- It performs zero writes and returns:
--   1. Counts: to_repair, skipped, ambiguous (keep real counts private).
--   2. Operator recovery list: membership_ids that will be updated and which
--      fields are currently NULL/blank, so they can be saved in a private
--      operator file for targeted rollback if ever needed.
--
-- Recovery (undo) using the saved private membership_id list:
--   BEGIN;
--   UPDATE app.staff_memberships
--   SET display_name = NULL, contact_email = NULL
--   WHERE role = 'owner' AND id = ANY(ARRAY[/* private membership_ids */]::uuid[]);
--   COMMIT;

-- 1. Summary counts (no PII)
WITH owner_candidates AS (
  SELECT
    m.id AS membership_id,
    m.organization_id,
    m.auth_user_id,
    NULLIF(btrim(m.display_name), '') IS NULL AS missing_name,
    NULLIF(btrim(m.contact_email), '') IS NULL AS missing_email
  FROM app.staff_memberships AS m
  WHERE m.role = 'owner'
    AND (
      NULLIF(btrim(m.display_name), '') IS NULL
      OR NULLIF(btrim(m.contact_email), '') IS NULL
    )
),
exact_links AS (
  SELECT
    oc.membership_id,
    count(*) AS exact_count,
    min(NULLIF(btrim(dr.full_name), '')) AS candidate_display_name,
    min(NULLIF(lower(btrim(dr.email)), '')) AS candidate_contact_email
  FROM owner_candidates AS oc
  JOIN private.provisioning_operations AS po
    ON po.membership_id = oc.membership_id
    AND po.organization_id = oc.organization_id
    AND po.auth_user_id = oc.auth_user_id
    AND po.application_id IS NOT NULL
  JOIN private.demo_requests AS dr
    ON dr.id = po.application_id
  GROUP BY oc.membership_id
),
partial_links AS (
  SELECT
    oc.membership_id,
    count(*) AS partial_count
  FROM owner_candidates AS oc
  JOIN private.provisioning_operations AS po
    ON (
      po.membership_id = oc.membership_id
      OR (
        po.organization_id = oc.organization_id
        AND po.auth_user_id = oc.auth_user_id
      )
    )
    AND NOT (
      po.membership_id = oc.membership_id
      AND po.organization_id = oc.organization_id
      AND po.auth_user_id = oc.auth_user_id
      AND po.application_id IS NOT NULL
    )
  GROUP BY oc.membership_id
),
classified AS (
  SELECT
    oc.membership_id,
    oc.missing_name,
    oc.missing_email,
    CASE
      WHEN COALESCE(el.exact_count, 0) > 1 OR COALESCE(pl.partial_count, 0) > 0 THEN 'ambiguous'
      WHEN COALESCE(el.exact_count, 0) = 1
        AND (
          (oc.missing_name AND el.candidate_display_name IS NOT NULL)
          OR (oc.missing_email AND el.candidate_contact_email IS NOT NULL)
        ) THEN 'to_repair'
      ELSE 'skipped'
    END AS classification
  FROM owner_candidates AS oc
  LEFT JOIN exact_links AS el
    ON el.membership_id = oc.membership_id
  LEFT JOIN partial_links AS pl
    ON pl.membership_id = oc.membership_id
)
SELECT
  count(*) FILTER (WHERE classification = 'to_repair') AS to_repair,
  count(*) FILTER (WHERE classification = 'skipped') AS skipped,
  count(*) FILTER (WHERE classification = 'ambiguous') AS ambiguous
FROM classified;

-- 2. Private operator recovery IDs (store privately, never publish)
WITH owner_candidates AS (
  SELECT
    m.id AS membership_id,
    m.organization_id,
    m.auth_user_id,
    NULLIF(btrim(m.display_name), '') IS NULL AS missing_name,
    NULLIF(btrim(m.contact_email), '') IS NULL AS missing_email
  FROM app.staff_memberships AS m
  WHERE m.role = 'owner'
    AND (
      NULLIF(btrim(m.display_name), '') IS NULL
      OR NULLIF(btrim(m.contact_email), '') IS NULL
    )
),
exact_links AS (
  SELECT
    oc.membership_id,
    count(*) AS exact_count,
    min(NULLIF(btrim(dr.full_name), '')) AS candidate_display_name,
    min(NULLIF(lower(btrim(dr.email)), '')) AS candidate_contact_email
  FROM owner_candidates AS oc
  JOIN private.provisioning_operations AS po
    ON po.membership_id = oc.membership_id
    AND po.organization_id = oc.organization_id
    AND po.auth_user_id = oc.auth_user_id
    AND po.application_id IS NOT NULL
  JOIN private.demo_requests AS dr
    ON dr.id = po.application_id
  GROUP BY oc.membership_id
),
partial_links AS (
  SELECT
    oc.membership_id,
    count(*) AS partial_count
  FROM owner_candidates AS oc
  JOIN private.provisioning_operations AS po
    ON (
      po.membership_id = oc.membership_id
      OR (
        po.organization_id = oc.organization_id
        AND po.auth_user_id = oc.auth_user_id
      )
    )
    AND NOT (
      po.membership_id = oc.membership_id
      AND po.organization_id = oc.organization_id
      AND po.auth_user_id = oc.auth_user_id
      AND po.application_id IS NOT NULL
    )
  GROUP BY oc.membership_id
)
SELECT
  oc.membership_id,
  oc.missing_name AS will_fill_display_name,
  oc.missing_email AS will_fill_contact_email
FROM owner_candidates AS oc
JOIN exact_links AS el
  ON el.membership_id = oc.membership_id
LEFT JOIN partial_links AS pl
  ON pl.membership_id = oc.membership_id
WHERE el.exact_count = 1
  AND COALESCE(pl.partial_count, 0) = 0
  AND (
    (oc.missing_name AND el.candidate_display_name IS NOT NULL)
    OR (oc.missing_email AND el.candidate_contact_email IS NOT NULL)
  )
ORDER BY oc.membership_id;
