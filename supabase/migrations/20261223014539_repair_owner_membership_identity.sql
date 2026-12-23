-- Safe, idempotent repair of missing Owner display_name and contact_email (#615).
--
-- Exact provenance only: private.provisioning_operations where membership_id,
-- organization_id, and auth_user_id all match the Owner membership, joined to
-- private.demo_requests by application_id. Never matches by similar name,
-- email, or phone. Never overwrites non-empty fields. Leaves ambiguous or
-- unsourced rows untouched. A second run updates zero rows.
BEGIN;

WITH owner_candidates AS (
  SELECT
    m.id AS membership_id,
    m.organization_id,
    m.auth_user_id,
    m.display_name AS current_display_name,
    m.contact_email AS current_contact_email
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
reparable AS (
  SELECT
    oc.membership_id,
    el.candidate_display_name,
    el.candidate_contact_email
  FROM owner_candidates AS oc
  JOIN exact_links AS el
    ON el.membership_id = oc.membership_id
  LEFT JOIN partial_links AS pl
    ON pl.membership_id = oc.membership_id
  WHERE el.exact_count = 1
    AND COALESCE(pl.partial_count, 0) = 0
    AND (
      (NULLIF(btrim(oc.current_display_name), '') IS NULL AND el.candidate_display_name IS NOT NULL)
      OR (NULLIF(btrim(oc.current_contact_email), '') IS NULL AND el.candidate_contact_email IS NOT NULL)
    )
)
UPDATE app.staff_memberships AS m
SET
  display_name = CASE
    WHEN NULLIF(btrim(m.display_name), '') IS NULL THEN r.candidate_display_name
    ELSE m.display_name
  END,
  contact_email = CASE
    WHEN NULLIF(btrim(m.contact_email), '') IS NULL THEN r.candidate_contact_email
    ELSE m.contact_email
  END
FROM reparable AS r
WHERE m.id = r.membership_id;

COMMIT;
