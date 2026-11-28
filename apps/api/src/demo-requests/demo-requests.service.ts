import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { attachSanitizedErrorMetadata } from '../telemetry/telemetry.errors.js';
import {
  DEMO_REQUEST_RATE_LIMITS,
  DemoRequestError,
  type DemoRequestInput,
} from './demo-requests.contract.js';
import {
  cleanupExpiredDemoRequestQuotas,
  consumeDemoRequestQuota,
} from './demo-requests.rate-limit.js';
import {
  demoRequestFingerprint,
  demoRequestKeyHash,
  sha256Hex,
} from './demo-requests.validation.js';

export type DemoRequestSubmitResult =
  | { readonly kind: 'created' }
  | { readonly kind: 'replayed' };

/**
 * Number of rows the last statement changed.
 *
 * The public insert must not use `RETURNING`: PostgreSQL applies the table's
 * SELECT policies to a returned row, and after the isolation migration the
 * applicant table has no policy that admits a public transaction. The affected
 * row count is therefore the only reliable signal that the application row was
 * created rather than skipped by the unique key.
 */
function affectedRows(result: unknown): number {
  if (result === null || typeof result !== 'object' ||
    !('count' in result) || typeof result.count !== 'number') {
    throw new Error('demo request insert returned no affected row count');
  }
  return result.count;
}

@Injectable()
export class DemoRequestsService {
  constructor(private readonly database: DatabaseService) {}

  /**
   * Persist one pending Book a Demo request.
   *
   * The whole path runs in one anonymous transaction: cross-instance quota
   * counters, the application row and its technical receipt commit or roll
   * back together. The application row is created first and the receipt is
   * written in the same transaction, so a failure can never leave a receipt
   * behind that would make a later retry look successful. No Auth user,
   * organization, staff membership or role is created. Any unexpected database
   * failure (including the bounded statement timeout) becomes a
   * service-unavailable error, never a fabricated success.
   */
  async submit(
    input: DemoRequestInput,
    idempotencyKey: string,
    clientAddress: string,
  ): Promise<DemoRequestSubmitResult> {
    const keyHash = demoRequestKeyHash(idempotencyKey);
    const fingerprint = demoRequestFingerprint(input);
    const addressBucket = `ip:${sha256Hex(clientAddress)}`;

    try {
      return await this.database.withAnonymousWrite(async (tx) => {
        await cleanupExpiredDemoRequestQuotas(tx);

        const global = await consumeDemoRequestQuota(
          tx,
          'global',
          DEMO_REQUEST_RATE_LIMITS.global.limit,
          DEMO_REQUEST_RATE_LIMITS.global.windowSeconds,
        );
        if (!global.allowed) {
          throw new DemoRequestError('RATE_LIMITED', {
            retryAfterSeconds: global.retryAfterSeconds,
          });
        }
        const address = await consumeDemoRequestQuota(
          tx,
          addressBucket,
          DEMO_REQUEST_RATE_LIMITS.perAddress.limit,
          DEMO_REQUEST_RATE_LIMITS.perAddress.windowSeconds,
        );
        if (!address.allowed) {
          throw new DemoRequestError('RATE_LIMITED', {
            retryAfterSeconds: address.retryAfterSeconds,
          });
        }

        // The receipt policies are scoped to this transaction-local key digest,
        // so neither receipt read can become a general read surface.
        await tx.execute(
          sql`SELECT set_config('gymtrack.demo_request_idempotency_key_hash', ${keyHash}, true)`,
        );

        // The application row is the authoritative record and its unique key
        // arbitrates concurrent submissions of the same key. No `RETURNING`
        // clause is used: a returned row would have to satisfy the table's
        // SELECT policies, and a public transaction has none.
        const inserted = await tx.execute(sql`
          INSERT INTO private.demo_requests
            (full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
          VALUES
            (${input.fullName}, ${input.email}, ${input.phone}, ${input.gymName},
             ${keyHash}, ${fingerprint})
          ON CONFLICT DO NOTHING
        `);
        if (affectedRows(inserted) === 1) {
          // The technical receipt carries the key digest and the body digest
          // only. It is written in the same transaction as the application row.
          await tx.execute(sql`
            INSERT INTO private.demo_request_receipts
              (idempotency_key_hash, request_fingerprint)
            VALUES (${keyHash}, ${fingerprint})
            ON CONFLICT (idempotency_key_hash) DO NOTHING
          `);
          return { kind: 'created' } as const;
        }

        // The key was already used. The stored body digest decides between a
        // replay of the same body and a conflicting body.
        const stored = await this.readStoredFingerprint(tx, keyHash);
        if (!stored) {
          // A conflict with no readable receipt is an internal inconsistency,
          // not proof that the earlier request succeeded.
          throw new Error('demo request receipt missing');
        }
        if (stored !== fingerprint) {
          throw new DemoRequestError('IDEMPOTENCY_CONFLICT');
        }
        return { kind: 'replayed' } as const;
      });
    } catch (error) {
      if (error instanceof DemoRequestError) throw error;
      const translated = new DemoRequestError('SERVICE_UNAVAILABLE');
      attachSanitizedErrorMetadata(translated, error);
      throw translated;
    }
  }

  /**
   * The body digest recorded for a key.
   *
   * The receipt relation is the receipt surface. While the deployed service is
   * still the one serving submissions, an application can exist without a
   * receipt; the fallback reads the digest from the application table and
   * records the missing receipt so later retries use the receipt surface.
   */
  private async readStoredFingerprint(
    tx: DatabaseTransaction,
    keyHash: string,
  ): Promise<string | undefined> {
    const [receipt] = await tx.execute<{ request_fingerprint: string }>(sql`
      SELECT request_fingerprint
      FROM private.demo_request_receipts
      WHERE idempotency_key_hash = ${keyHash}
    `);
    if (receipt) return receipt.request_fingerprint;

    const [application] = await tx.execute<{ request_fingerprint: string }>(sql`
      SELECT request_fingerprint
      FROM private.demo_requests
      WHERE idempotency_key_hash = ${keyHash}
    `);
    if (!application) return undefined;

    await tx.execute(sql`
      INSERT INTO private.demo_request_receipts
        (idempotency_key_hash, request_fingerprint)
      VALUES (${keyHash}, ${application.request_fingerprint})
      ON CONFLICT (idempotency_key_hash) DO NOTHING
    `);
    return application.request_fingerprint;
  }
}
