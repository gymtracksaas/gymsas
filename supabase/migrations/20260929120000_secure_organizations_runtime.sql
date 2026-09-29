BEGIN;

CREATE SCHEMA IF NOT EXISTS app_private;

DO $$
BEGIN
  IF to_regclass('app_private.organizations') IS NOT NULL THEN
    RAISE EXCEPTION 'app_private.organizations already exists; refusing an implicit merge';
  END IF;

  IF to_regclass('public.organizations') IS NULL THEN
    RAISE EXCEPTION 'public.organizations is missing; refusing to create an empty replacement';
  END IF;

  ALTER TABLE public.organizations SET SCHEMA app_private;
END;
$$;

ALTER TABLE app_private.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.organizations FORCE ROW LEVEL SECURITY;

REVOKE ALL ON SCHEMA app_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE app_private.organizations FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
