import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';

const derive = promisify(scrypt);

export function cashPin(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9]{6}$/.test(value)) invalidRequest();
  return value;
}

export async function newVerifier(pin: string) {
  const salt = randomBytes(16).toString('hex');
  const digest = await derive(pin, salt, 64) as Buffer;
  return salt + ':' + digest.toString('hex');
}

export async function checkCashCode(tx: DatabaseTransaction, actorId: string, pin: string):
  Promise<'CASH_CODE_REQUIRED' | 'CASH_CODE_LOCKED' | 'CASH_CODE_INVALID' | undefined> {
  const [row] = await tx.execute<{ verifier: string; blocked: boolean }>(sql`
    SELECT verifier, coalesce(blocked_until > clock_timestamp(), false) AS blocked
    FROM private.owner_cash_codes WHERE auth_user_id = ${actorId} FOR UPDATE`);
  if (!row) return 'CASH_CODE_REQUIRED';
  if (row.blocked) return 'CASH_CODE_LOCKED';
  const [salt, stored] = row.verifier.split(':');
  const digest = await derive(pin, salt, 64) as Buffer;
  if (!timingSafeEqual(digest, Buffer.from(stored, 'hex'))) {
    const [updated] = await tx.execute<{ locked: boolean }>(sql`
      UPDATE private.owner_cash_codes SET
        failures = CASE WHEN blocked_until IS NOT NULL THEN 1 ELSE failures + 1 END,
        blocked_until = CASE WHEN blocked_until IS NULL AND failures >= 4
          THEN clock_timestamp() + interval '15 minutes' ELSE NULL END
      WHERE auth_user_id = ${actorId} RETURNING blocked_until IS NOT NULL AS locked`);
    return updated.locked ? 'CASH_CODE_LOCKED' : 'CASH_CODE_INVALID';
  }
  await tx.execute(sql`UPDATE private.owner_cash_codes SET failures=0, blocked_until=NULL
    WHERE auth_user_id=${actorId} AND (failures <> 0 OR blocked_until IS NOT NULL)`);
  return undefined;
}
