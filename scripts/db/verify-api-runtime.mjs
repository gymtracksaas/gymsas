import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { verifyRuntimeProof } from './runtime-contract.mjs';
import { latestRegisteredVersion, resolveCatalogVersion } from './catalog-version.mjs';
import { hostedClockVerdict, postgresLocalTimes } from './morocco-clock.mjs';

const requestedCatalogVersion = resolveCatalogVersion(process.argv.slice(2), latestRegisteredVersion());
if (!requestedCatalogVersion) {
  process.stderr.write('Usage: node scripts/db/verify-api-runtime.mjs [--catalog-version=YYYYMMDDHHMMSS]\n');
  process.exitCode = 2;
}

// Supply the API's own DATABASE_URL through the approved runtime-secret path.
// Never fall back to MIGRATION_DATABASE_URL or a SQL Editor session.
if (process.exitCode === 2) {
  // Argument validation already reported the actionable usage error.
} else if (!process.env.DATABASE_URL) {
  process.stdout.write('API connection verification PENDING: DATABASE_URL unavailable.\n');
  process.exitCode = 1;
} else {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres').default ?? require('postgres');
  const sql = postgres(process.env.DATABASE_URL, {
    prepare: false, max: 1, connect_timeout: 15, onnotice: () => {},
  });
  try {
    const { clock, ...proof } = await sql.begin('read only', async tx => {
      const [identity] = await tx`SELECT current_user, session_user, rolsuper, rolbypassrls,
        rolcreatedb, rolcreaterole, rolreplication FROM pg_roles WHERE rolname=current_user`;
      const schemas = await tx`SELECT n.nspname AS name,
        has_schema_privilege(current_user,n.oid,'USAGE') AS usage,
        has_schema_privilege(current_user,n.oid,'CREATE') AS create
        FROM pg_namespace n WHERE n.nspname IN ('app','private') ORDER BY n.nspname`;
      const tables = await tx`SELECT n.nspname AS schema, c.relname AS name,
        pg_get_userbyid(c.relowner) AS owner,
        c.relrowsecurity AS rls, c.relforcerowsecurity AS "forceRls",
        row_security_active(c.oid) AS "effectiveRls",
        pg_has_role(current_user,c.relowner,'MEMBER') AS "ownsTable",
        has_table_privilege(current_user,c.oid,'SELECT') AS "select",
        has_table_privilege(current_user,c.oid,'INSERT') AS "insert",
        has_table_privilege(current_user,c.oid,'UPDATE') AS "update",
        has_table_privilege(current_user,c.oid,'DELETE') AS "delete",
        has_table_privilege(current_user,c.oid,'TRUNCATE') AS "truncate",
        has_table_privilege(current_user,c.oid,'REFERENCES') AS "references",
        has_table_privilege(current_user,c.oid,'TRIGGER') AS "trigger",
        COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
          WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
          AND has_column_privilege(current_user,c.oid,a.attnum,'SELECT')), ARRAY[]::text[]) AS "selectColumns",
        COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
          WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
          AND has_column_privilege(current_user,c.oid,a.attnum,'INSERT')), ARRAY[]::text[]) AS "insertColumns",
        COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
          WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
          AND has_column_privilege(current_user,c.oid,a.attnum,'UPDATE')), ARRAY[]::text[]) AS "updateColumns",
        COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
          WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
          AND has_column_privilege(current_user,c.oid,a.attnum,'REFERENCES')), ARRAY[]::text[]) AS "referenceColumns"
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ('app','private') AND c.relkind IN ('r','p')
        ORDER BY n.nspname,c.relname`;
      const [server] = await tx`SELECT current_setting('server_version_num')::int AS version`;
      const clock = hostedClockVerdict(server.version, await postgresLocalTimes(tx));
      return { identity, schemas, tables, clock };
    });
    process.stdout.write(`API connection observation ${new Date().toISOString()}: ${JSON.stringify(proof)}\n`);
    try {
      verifyRuntimeProof(proof, requestedCatalogVersion);
    } catch (error) {
      process.stderr.write(`API connection privilege contract mismatch: ${error.message}\n`);
      process.exitCode = 1;
    }
    (clock.failed ? process.stderr : process.stdout).write(`${clock.message}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${clock.message}\n`);
    if (clock.failed) process.exitCode = 1;
  } catch {
    process.stderr.write('API connection verification failed; connection details suppressed.\n');
    process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
  }
}
