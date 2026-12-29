import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { runArchiveWorker, type ArchiveBatch } from '../member-auto-archive/archive-worker.js';
import { supabaseRoot } from './supabase-root.js';

type ProcessBatch = (
  tx: postgres.TransactionSql,
  ...input: Parameters<ArchiveBatch>
) => Promise<'drained' | 'more'>;

export function archiveConnectionOptions(connection: string) {
  const url = URL.parse(connection);
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname)
    || url.port !== '6543' || !/^gymtrack_archive\.[a-z0-9]+$/.test(url.username)
    || !url.password || url.pathname !== '/postgres') {
    throw new Error('Expected dedicated archive transaction pooler');
  }
  url.search = '';
  url.hash = '';
  return {
    connection: url.toString(),
    options: {
      prepare: false, fetch_types: false, max: 1, connect_timeout: 3, query_timeout: 4,
      ssl: { ca: supabaseRoot, rejectUnauthorized: true },
    },
  };
}

export async function claimArchiveRun(tx: postgres.TransactionSql, owner: string) {
  const rows = await tx`
    INSERT INTO private.member_auto_archive_lease AS lease (owner_id, expires_at)
    VALUES (${owner}, statement_timestamp() + interval '90 seconds')
    ON CONFLICT (singleton) DO UPDATE SET
      owner_id = excluded.owner_id, expires_at = excluded.expires_at
    WHERE lease.owner_id = excluded.owner_id OR lease.expires_at <= statement_timestamp()
    RETURNING singleton
  `;
  return rows.length === 1;
}

export async function runArchiveJob(
  request: Parameters<typeof runArchiveWorker>[0],
  secret: string | undefined,
  connection: string,
  store: {
    processBatch: ProcessBatch;
  },
) {
  const owner = randomUUID();
  let client: postgres.Sql | undefined;
  const transact: ArchiveBatch = async (limit, decide) => {
    if (!client) {
      const { connection: url, options } = archiveConnectionOptions(connection);
      client = postgres(url, options);
    }
    return client.begin(async (tx) => {
      const [gate] = await tx<{ permitted: boolean; acquired: boolean }[]>`
        SELECT current_user = 'gymtrack_archive' AND session_user = current_user
            AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AS permitted,
          pg_try_advisory_xact_lock(804, 1) AS acquired,
          set_config('statement_timeout', '3s', true),
          set_config('lock_timeout', '250ms', true),
          set_config('transaction_timeout', '8s', true)
        FROM pg_catalog.pg_roles WHERE rolname = current_user
      `;
      if (gate?.permitted !== true) throw new Error('Invalid archive job identity');
      if (gate.acquired !== true) return 'busy';
      if (!(await claimArchiveRun(tx, owner))) return 'busy';
      return store.processBatch(tx, limit, decide);
    });
  };
  try {
    return await runArchiveWorker(request, secret, transact);
  } finally {
    await client?.end({ timeout: 1 });
  }
}
