import { createRequire } from 'node:module';

// Supply the API's own DATABASE_URL through the approved runtime-secret path.
// Never fall back to MIGRATION_DATABASE_URL or a SQL Editor session.
if (!process.env.DATABASE_URL) {
  process.stdout.write('API connection verification PENDING: DATABASE_URL unavailable.\n');
  process.exitCode = 1;
} else {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres');
  const sql = postgres(process.env.DATABASE_URL, {
    prepare: false, max: 1, connect_timeout: 15, onnotice: () => {},
  });
  try {
    const proof = await sql.begin('read only', async tx => {
      const [identity] = await tx`SELECT current_user, session_user, rolsuper, rolbypassrls,
        rolcreatedb, rolcreaterole, rolreplication FROM pg_roles WHERE rolname=current_user`;
      const tables = await tx`SELECT c.relname, pg_get_userbyid(c.relowner) AS owner,
        c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
        row_security_active(c.oid) AS effective_rls,
        pg_has_role(current_user,c.relowner,'MEMBER') AS owns_table,
        has_schema_privilege(current_user,n.oid,'USAGE') AS schema_usage,
        has_schema_privilege(current_user,n.oid,'CREATE') AS schema_create,
        has_table_privilege(current_user,c.oid,'SELECT') AS select,
        (has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
         has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES')) AS writes
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='app' AND c.relname IN
          ('organizations','sites','staff_memberships','site_assignments')
          AND c.relkind IN ('r','p') ORDER BY c.relname`;
      const policies = await tx`SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
        FROM pg_policies WHERE schemaname='app' AND tablename IN
          ('organizations','sites','staff_memberships','site_assignments') ORDER BY tablename, policyname`;
      const [historyAccess] = await tx`SELECT EXISTS (SELECT 1 FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='supabase_migrations' AND c.relname='schema_migrations'
        AND has_schema_privilege(current_user,n.oid,'USAGE') AND has_table_privilege(current_user,c.oid,'SELECT')) AS allowed`;
      const history = historyAccess.allowed
        ? await tx`SELECT version FROM supabase_migrations.schema_migrations ORDER BY version`
        : 'PENDING: runtime has no migration-history grant; corroborate with authorized read-only migration catalog verification';
      return { identity, tables, policies, history };
    });
    process.stdout.write(`API connection observation ${new Date().toISOString()}: ${JSON.stringify(proof)}\n`);
    const safe = proof.identity?.current_user === 'gymtrack_runtime' && proof.identity?.session_user === 'gymtrack_runtime' &&
      ['rolsuper','rolbypassrls','rolcreatedb','rolcreaterole','rolreplication'].every(key => proof.identity[key] === false) &&
      proof.tables.length === 4 && proof.tables.every(row => row.rls && row.force_rls && row.effective_rls &&
        !row.owns_table && row.select && row.schema_usage && !row.schema_create && !row.writes);
    if (!safe) process.exitCode = 1;
  } catch {
    process.stderr.write('API connection verification failed; connection details suppressed.\n');
    process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
  }
}
