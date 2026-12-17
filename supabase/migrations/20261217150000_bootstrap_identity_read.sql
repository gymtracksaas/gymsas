BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.bootstrap_identity_read(
  p_auth_user_id uuid,
  p_statement_timeout_ms integer,
  p_lock_timeout_ms integer
)
RETURNS TABLE (
  "authUserId" uuid,
  generation integer,
  state text,
  "organizationId" uuid,
  "operationId" uuid,
  "staffOperationId" uuid,
  "issuedAt" timestamp with time zone,
  "expiresAt" timestamp with time zone,
  "invalidBefore" timestamp with time zone,
  "completedAt" timestamp with time zone,
  "revokedAt" timestamp with time zone,
  "mutationId" uuid,
  "mutationKind" text,
  "mutationStatus" text,
  "mutationGeneration" integer,
  allowed boolean,
  "organizationStatus" text
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM set_config('gymtrack.auth_user_id', p_auth_user_id::text, true),
    set_config('jit', 'off', true);
  IF p_statement_timeout_ms IS NOT NULL THEN
    PERFORM set_config('statement_timeout', p_statement_timeout_ms::text, true);
  END IF;
  IF p_lock_timeout_ms IS NOT NULL THEN
    PERFORM set_config('lock_timeout', p_lock_timeout_ms::text, true);
  END IF;
  RETURN QUERY
  SELECT g.auth_user_id, g.generation, g.state, g.organization_id, g.operation_id,
    g.staff_operation_id, g.issued_at, g.expires_at, g.invalid_before, g.completed_at,
    g.revoked_at, g.mutation_id, g.mutation_kind, g.mutation_status, g.mutation_generation,
    private.credential_gate_allows_business_access(),
    private.credential_onboarding_organization_status()
  FROM (SELECT 1) AS anchor
  LEFT JOIN private.credential_gates g ON g.auth_user_id = p_auth_user_id
  LIMIT 1;
END
$$;

REVOKE ALL ON FUNCTION private.bootstrap_identity_read(uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bootstrap_identity_read(uuid, integer, integer) TO gymtrack_runtime;

COMMIT;
