import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DatabaseService } from '../database/database.service.js';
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

@Injectable()
export class DemoRequestsService {
  constructor(private readonly database: DatabaseService) {}

  /**
   * Persist one pending Book a Demo request.
   *
   * The whole path runs in one anonymous transaction: cross-instance quota
   * counters, the idempotency receipt and the pending row commit or roll back
   * together. No Auth user, organization, staff membership or role is created.
   * Any unexpected database failure (including the bounded statement timeout)
   * becomes a service-unavailable error, never a fabricated success.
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

        // The idempotency SELECT policy is scoped to this transaction-local key
        // digest, so the receipt read can never become a general read surface.
        await tx.execute(
          sql`SELECT set_config('gymtrack.demo_request_idempotency_key_hash', ${keyHash}, true)`,
        );

        const inserted = await tx.execute<{ inserted: number }>(sql`
          INSERT INTO private.demo_requests
            (full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
          VALUES
            (${input.fullName}, ${input.email}, ${input.phone}, ${input.gymName},
             ${keyHash}, ${fingerprint})
          ON CONFLICT (idempotency_key_hash) DO NOTHING
          RETURNING 1 AS inserted
        `);
        if (inserted.length > 0) {
          return { kind: 'created' } as const;
        }

        const [existing] = await tx.execute<{ request_fingerprint: string }>(sql`
          SELECT request_fingerprint
          FROM private.demo_requests
          WHERE idempotency_key_hash = ${keyHash}
        `);
        if (!existing) {
          // A conflict with no readable receipt is an internal inconsistency,
          // not proof that the earlier request succeeded.
          throw new Error('demo request receipt missing');
        }
        if (existing.request_fingerprint !== fingerprint) {
          throw new DemoRequestError('IDEMPOTENCY_CONFLICT');
        }
        return { kind: 'replayed' } as const;
      });
    } catch (error) {
      if (error instanceof DemoRequestError) throw error;
      // Never surface a database or driver message; never report success.
      throw new DemoRequestError('SERVICE_UNAVAILABLE');
    }
  }
}
