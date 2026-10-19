import { sql } from 'drizzle-orm';

import type { DatabaseTransaction } from '../database/database.service.js';
import { DEMO_REQUEST_QUOTA_RETENTION_SECONDS } from './demo-requests.contract.js';

/**
 * Deployment-wide fixed-window quota counters.
 *
 * Every API instance shares these rows, so the counters bound submissions
 * across Vercel instances; a process-local counter would not. The bucket key is
 * a one-way digest supplied by the caller; the raw client address never reaches
 * this module.
 */

export interface DemoRequestQuota {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

/**
 * Delete counters whose window is long past. The RLS DELETE policy only permits
 * rows older than 24 hours, so this can never remove a live bucket.
 */
export async function cleanupExpiredDemoRequestQuotas(
  tx: DatabaseTransaction,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM private.demo_request_rate_limits
    WHERE window_started_at < now() - make_interval(secs => ${DEMO_REQUEST_QUOTA_RETENTION_SECONDS}::double precision)
  `);
}

/**
 * Atomically consume one slot in a fixed window and report the outcome.
 *
 * `INSERT ... ON CONFLICT DO UPDATE` takes a row lock, so concurrent requests
 * from independent instances serialize on the counter row instead of each
 * keeping a private count. The transaction-local bucket setting scopes the RLS
 * policies to this one row.
 */
export async function consumeDemoRequestQuota(
  tx: DatabaseTransaction,
  bucketKey: string,
  limit: number,
  windowSeconds: number,
): Promise<DemoRequestQuota> {
  await tx.execute(
    sql`SELECT set_config('gymtrack.demo_rate_bucket', ${bucketKey}, true)`,
  );

  const [row] = await tx.execute<{
    request_count: number;
    retry_after_seconds: number;
  }>(sql`
    INSERT INTO private.demo_request_rate_limits AS r
      (bucket_key, window_started_at, request_count, updated_at)
    VALUES (${bucketKey}, now(), 1, now())
    ON CONFLICT (bucket_key) DO UPDATE
      SET request_count = CASE
            WHEN r.window_started_at > now() - make_interval(secs => ${windowSeconds}::double precision)
              THEN r.request_count + 1
            ELSE 1
          END,
          window_started_at = CASE
            WHEN r.window_started_at > now() - make_interval(secs => ${windowSeconds}::double precision)
              THEN r.window_started_at
            ELSE now()
          END,
          updated_at = now()
    RETURNING request_count,
      GREATEST(1, ceil(extract(epoch FROM
        (window_started_at + make_interval(secs => ${windowSeconds}::double precision) - now())
      )))::int AS retry_after_seconds
  `);

  if (!row) {
    // The upsert returns exactly one row; a missing row is an internal fault.
    throw new Error('demo request quota row missing');
  }

  return {
    allowed: Number(row.request_count) <= limit,
    retryAfterSeconds: Number(row.retry_after_seconds),
  };
}
