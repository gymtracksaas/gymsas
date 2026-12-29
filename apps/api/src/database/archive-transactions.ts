import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import type { ArchiveBatchSummary } from '../member-auto-archive/archive-store.js';
import { runArchiveWorker, type ArchiveBatch } from '../member-auto-archive/archive-worker.js';
import { supabaseRoot } from './supabase-root.js';

type ProcessBatch = (
  tx: postgres.TransactionSql,
  ...input: Parameters<ArchiveBatch>
) => Promise<'drained' | 'more'>;

export type ArchiveBatchStore = {
  processBatch: ProcessBatch;
  commitBatch?: () => ArchiveBatchSummary | null;
  discardBatch?: () => void;
};

export type ArchiveJobHooks = {
  onBatch?: (summary: ArchiveBatchSummary) => void;
};

export type ArchiveAlertKind = 'failed' | 'backlog' | 'missed';

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function errorCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  const queue: unknown[] = [error];
  let visited = 0;
  while (queue.length > 0 && visited < 32) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    visited += 1;
    if ('code' in current && typeof current.code === 'string') return current.code;
    if ('cause' in current && current.cause !== undefined) queue.push(current.cause);
    if ('errors' in current && isUnknownArray(current.errors)) {
      for (const nested of current.errors) queue.push(nested);
    }
  }
  return undefined;
}

function retryableBatchError(error: unknown) {
  const code = errorCode(error);
  return code === '40P01' || code === '55P03';
}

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
  store: ArchiveBatchStore,
  hooks?: ArchiveJobHooks,
) {
  const owner = randomUUID();
  let client: postgres.Sql | undefined;
  const transact: ArchiveBatch = async (limit, decide) => {
    if (!client) {
      const { connection: url, options } = archiveConnectionOptions(connection);
      client = postgres(url, options);
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        const result = await client.begin(async (tx) => {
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
        if (result !== 'busy') {
          const summary = store.commitBatch?.();
          if (summary) hooks?.onBatch?.(summary);
        }
        return result;
      } catch (error) {
        store.discardBatch?.();
        if (attempt === 0 && retryableBatchError(error)) continue;
        throw error;
      }
    }
  };
  try {
    return await runArchiveWorker(request, secret, transact);
  } finally {
    await client?.end({ timeout: 1 });
  }
}

export async function reportArchiveAlert(connection: string, kind: ArchiveAlertKind): Promise<number> {
  const { connection: url, options } = archiveConnectionOptions(connection);
  const client = postgres(url, options);
  try {
    return await client.begin(async (tx) => {
      const rows = await tx<{ permitted: boolean; added: number | null }[]>`
        WITH gate AS (
          SELECT current_user = 'gymtrack_archive' AND session_user = current_user
              AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AS permitted,
            set_config('statement_timeout', '3s', true),
            set_config('lock_timeout', '250ms', true),
            set_config('transaction_timeout', '8s', true)
          FROM pg_catalog.pg_roles WHERE rolname = current_user
        ), alerted AS (
          SELECT private.report_member_auto_archive_alert(${kind}::text) AS added
          FROM gate
          WHERE gate.permitted
        )
        SELECT gate.permitted, alerted.added
        FROM gate
        LEFT JOIN alerted ON true
      `;
      const row = rows[0];
      if (row?.permitted !== true) throw new Error('Invalid archive job identity');
      return row.added ?? 0;
    });
  } finally {
    await client.end({ timeout: 1 });
  }
}
