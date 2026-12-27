# Supabase database guide

Use Supabase read-only diagnostics to inspect PostgreSQL 17 query performance (`extensions.pg_stat_statements`), Performance & Security Advisors, Postgres/Auth/Pooler logs, locks, table sizes, and index usage across DEV and PROD. Correlate database findings with [Grafana API/DB metrics & Tempo traces](grafana-agent.md), [Sentry web telemetry](sentry-agent.md), and local isolated benchmarks (`pnpm perf:database`).

Never apply schema migrations, DDL, or writes through Supabase MCP or Management API shortcuts—all schema changes stay in versioned SQL following [database-migrations.md](../database-migrations.md).

## Access Supabase (priority fallback order)

Check live Supabase diagnostics only when a task requests database diagnostics or investigates hosted DEV/PROD slowness, lock contention, pool pressure, or Postgres/Auth errors. Routine local code work never needs hosted Supabase access.

Use the first available path on the machine:

1. **Supabase MCP (`supabase` MCP server in `--read-only` mode — preferred when available):**
   If the session exposes `supabase` MCP tools (`list_projects`, `get_advisors`, `execute_sql`, `query_logs`, `list_tables`, `list_migrations`, `list_extensions`, etc.), use them directly. The local MCP server enforces PostgreSQL read-only transactions (`ERROR 25006` on any write attempt).
2. **Local Supabase CLI (`supabase`):**
   If `supabase` CLI is installed and authenticated (`supabase projects list`), use read-only inspection commands (`supabase inspect db outliers`, `blocking`, `seq-scans`, `index-usage`, `unused-indexes`, `bloat`, `vacuum-stats`, `table-sizes`) only after verifying the exact linked project ref. Check `supabase --version` and `--help` first because CLI v2 and v3 flags differ.
3. **`SUPABASE_ACCESS_TOKEN` API fallback (machines without MCP or CLI):**
   When neither MCP nor CLI is configured on the machine, query the Supabase Management API (`https://api.supabase.com/v1`) with `SUPABASE_ACCESS_TOKEN` (`sbp_...`). [`pnpm env:run`](../../README.md#use-a-key-the-apps-do-not-load) takes it from the shell, Infisical DEV or root `.env.dev`. Only for authorized PROD checks, use `node --env-file=.env.prod` in a clean shell (never source the file or print tokens).
   - **Always pass `"read_only": true`** on `POST /v1/projects/<ref>/database/query` so PostgreSQL rejects any accidental write at the transaction boundary.
   - **Do not use `MIGRATION_DATABASE_URL` (`postgres`)** for routine read-only debugging unless explicitly authorized; it carries DDL/write privileges.
4. **Graceful fallback when no Supabase access exists:**
   A teammate or fresh checkout may have neither MCP, CLI, nor `SUPABASE_ACCESS_TOKEN`. If all paths above are unavailable or return auth errors, **do not fail the whole task or invent telemetry**:
   - Report clearly that live Supabase diagnostics are unavailable from this environment (mark only the live DB check as `BLOCKED`).
   - Continue all independent work (SQL/RLS code tracing, local `pnpm test:database`, and `pnpm perf:database` with `EXPLAIN (ANALYZE, BUFFERS)`).

## Projects and environments

| Environment | Project ref | Project name | Region |
| --- | --- | --- | --- |
| DEV | `hlycqcypnlycidpgkkyb` | `gym track DB DEV-TEST` | `eu-west-1` |
| PROD | `jxjdgoleefgdqlfpjsji` | `gym track DB PROD` | `eu-central-1` |

Read the PostgreSQL version live (`SHOW server_version`) when it matters. Always state which project ref (DEV vs PROD) was queried. Never run write statements, `EXPLAIN ANALYZE` on mutating statements, `pg_stat_statements_reset()`, or session termination on shared DEV or PROD.

## Common read-only diagnostics

### Via Supabase MCP (preferred)

- Confirm projects: `list_projects`
- Check Performance & Security Advisors: `get_advisors` (`project_id`, `type: "performance"` or `"security"`)
- Check platform logs (Postgres, Auth, Pooler): `query_logs` (`project_id`, `service`)
- Inspect top SQL by total time (`execute_sql`, read-only):

```sql
SELECT
  queryid,
  calls,
  round(total_exec_time::numeric, 1) AS total_ms,
  round(mean_exec_time::numeric, 2) AS mean_ms,
  rows,
  shared_blks_hit,
  shared_blks_read,
  left(regexp_replace(query, '\s+', ' ', 'g'), 140) AS query_sample
FROM extensions.pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
ORDER BY total_exec_time DESC
LIMIT 15;
```

- Check active queries / lock waits (`execute_sql`, read-only):

```sql
SELECT pid, state, wait_event_type, wait_event,
       now() - query_start AS elapsed,
       left(regexp_replace(query, '\s+', ' ', 'g'), 120) AS query_sample
FROM pg_stat_activity
WHERE datname = current_database() AND state <> 'idle'
ORDER BY elapsed DESC
LIMIT 20;
```

### Via the Management API fallback (no MCP/CLI)

Never source an env file into a shell or print `SUPABASE_ACCESS_TOKEN`. Always include `"read_only": true`:

```bash
pnpm env:run SUPABASE_ACCESS_TOKEN node --input-type=module -e '
const token = process.env.SUPABASE_ACCESS_TOKEN;
if (!token) { console.error("SUPABASE_ACCESS_TOKEN missing"); process.exit(2); }
const ref = "hlycqcypnlycidpgkkyb"; // DEV; use jxjdgoleefgdqlfpjsji for PROD
const base = "https://api.supabase.com/v1";
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

const perf = await fetch(`${base}/projects/${ref}/advisors/performance`, { headers }).then(r => r.json());
const pgss = await fetch(`${base}/projects/${ref}/database/query`, {
  method: "POST",
  headers,
  body: JSON.stringify({
    query: "SELECT count(*)::int AS pgss_rows FROM extensions.pg_stat_statements",
    read_only: true
  })
}).then(r => r.json());
console.log("performance advisor lints:", perf?.lints?.length ?? perf);
console.log("pg_stat_statements:", pgss);
'
```

## Permissions, privacy, and evidence

- Read-only diagnostics (`list_*`, `get_advisors`, `query_logs`, and `read_only: true` SQL against catalog/stats views) may run autonomously.
- Never query or copy customer/member PII rows into issues, pull requests, or reports. Stick to aggregate catalog/stats views (`pg_stat_statements`, `pg_stat_user_tables`, `pg_stat_user_indexes`, `pg_stat_activity`, `pg_locks`, Advisors) and sanitized query fingerprints.
- Remember `pg_stat_statements` aggregates counters since the last reset (not per-execution p95); combine it with Grafana Tempo DB spans and local `pnpm perf:database` (`EXPLAIN (ANALYZE, BUFFERS)` through `gymtrack_runtime`) before writing an index or SQL migration.
