const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function openSessionSql(userId: string, sessionId: string): string {
  if (!uuid.test(userId) || !uuid.test(sessionId)) throw new Error('A session fixture needs UUIDs');
  return `INSERT INTO auth.sessions(id, user_id, created_at)
    SELECT '${sessionId}', id, now() FROM auth.users WHERE id = '${userId}' ON CONFLICT (id) DO NOTHING`;
}

export function closeSessionsSql(sessionIds: readonly string[]): string {
  if (!sessionIds.every((id) => uuid.test(id))) throw new Error('A session fixture needs UUIDs');
  return `DELETE FROM auth.sessions WHERE id = ANY (ARRAY[${sessionIds.map((id) => `'${id}'`).join(',')}]::uuid[])`;
}

export const sessionPlatformFixture = `
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
      CREATE ROLE supabase_auth_admin;
    END IF;
  END $$;
  CREATE TABLE auth.sessions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at timestamptz
  );
  CREATE SCHEMA realtime;
  CREATE TABLE realtime.messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    topic text NOT NULL,
    extension text NOT NULL
  );
  ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
  ALTER TABLE realtime.messages FORCE ROW LEVEL SECURITY;
  GRANT USAGE ON SCHEMA realtime TO authenticated;
  GRANT SELECT ON TABLE realtime.messages TO authenticated;
  CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS
    'SELECT current_setting(''realtime.topic'', true)';
  GRANT EXECUTE ON FUNCTION realtime.topic() TO authenticated;
`;
