-- Run only in Supabase DEV project hlycqcypnlycidpgkkyb.
-- One row per provisioning operation and Owner delivery generation.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';

WITH target AS (
  SELECT
    o.id AS organization_id,
    o.status AS organization_status,
    p.application_id,
    p.id AS provisioning_operation_id,
    p.reserved_principal_id,
    p.auth_user_id AS provisioning_auth_user_id,
    p.membership_id AS provisioning_membership_id,
    p.created_at AS provisioning_created_at,
    p.updated_at AS provisioning_updated_at,
    m.auth_user_id AS owner_auth_user_id,
    m.revoked_at AS owner_membership_revoked_at
  FROM app.organizations AS o
  LEFT JOIN private.provisioning_operations AS p
    ON p.organization_id = o.id
  -- Read gate/Auth data only after ledger identity and Owner membership agree.
  LEFT JOIN app.staff_memberships AS m
    ON m.id = p.membership_id
   AND m.organization_id = o.id
   AND m.auth_user_id = p.auth_user_id
   AND p.auth_user_id = p.reserved_principal_id
   AND m.role = 'owner'
  WHERE o.slug = 'alpha-gym-c02a93ea8a5a'
)
SELECT
  transaction_timestamp() AS observed_at,
  current_setting('transaction_read_only') AS transaction_read_only,
  t.organization_id,
  t.organization_status,
  t.application_id,
  t.provisioning_operation_id,
  t.reserved_principal_id,
  t.provisioning_auth_user_id,
  t.provisioning_membership_id,
  t.owner_auth_user_id,
  (t.owner_auth_user_id IS NOT NULL) AS owner_identity_resolved,
  t.owner_membership_revoked_at,
  t.provisioning_created_at,
  t.provisioning_updated_at,

  (g.auth_user_id IS NOT NULL) AS gate_present,
  g.organization_id AS gate_organization_id,
  g.state AS gate_state,
  g.generation AS gate_generation,
  g.operation_id AS gate_operation_id,
  g.staff_operation_id AS gate_staff_operation_id,
  (g.organization_id = t.organization_id) AS gate_organization_matches,
  (g.operation_id = t.provisioning_operation_id) AS gate_operation_matches,
  g.mutation_id,
  g.mutation_kind,
  g.mutation_status,
  g.mutation_generation,
  g.issued_at,
  g.expires_at,
  g.invalid_before,
  g.completed_at,
  g.revoked_at,
  g.created_at AS gate_created_at,
  g.updated_at AS gate_updated_at,

  i.id AS delivery_intent_id,
  i.generation AS delivery_generation,
  i.operation_id AS delivery_operation_id,
  i.staff_operation_id AS delivery_staff_operation_id,
  i.status AS delivery_status,
  i.failure_code AS delivery_failure_code,
  i.credentials_issued_at,
  i.sent_at AS delivery_sent_at,
  i.created_at AS delivery_created_at,
  i.updated_at AS delivery_updated_at,

  (u.id IS NOT NULL) AS auth_record_present,
  u.raw_app_meta_data ->> 'gymtrack_provisioning_operation_id'
    AS auth_operation_id,
  u.raw_app_meta_data ->> 'gymtrack_credential_generation'
    AS auth_generation,
  u.raw_app_meta_data ->> 'gymtrack_credential_mutation_id'
    AS auth_mutation_id,
  u.created_at AS auth_created_at,
  u.updated_at AS auth_updated_at,
  a.completion_audit_count,
  a.completion_audit_first_at,
  a.completion_audit_last_at
FROM target AS t
LEFT JOIN private.credential_gates AS g
  ON g.auth_user_id = t.owner_auth_user_id
LEFT JOIN private.credential_delivery_intents AS i
  ON i.auth_user_id = t.owner_auth_user_id
 AND i.organization_id = t.organization_id
LEFT JOIN auth.users AS u
  ON u.id = t.owner_auth_user_id
LEFT JOIN LATERAL (
  SELECT count(*)::integer AS completion_audit_count,
         min(e.created_at) AS completion_audit_first_at,
         max(e.created_at) AS completion_audit_last_at
  FROM private.audit_events AS e
  WHERE e.actor_auth_user_id = t.owner_auth_user_id
    AND e.organization_id = t.organization_id
    AND e.event_type = 'credential.change_completed'
    AND e.metadata ->> 'operationId' = t.provisioning_operation_id::text
    AND e.metadata ->> 'generation' = '1'
    AND e.metadata ->> 'mutationId' = '2386bd71-6257-4cd8-99d2-3fad8fbe20f5'
) AS a ON true
ORDER BY t.provisioning_created_at, t.provisioning_operation_id,
         i.generation;

COMMIT;
