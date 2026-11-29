import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';

const derive = promisify(scrypt);

export function cashPin(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9]{4}$/.test(value)) invalidRequest();
  return value;
}

export async function newVerifier(pin: string) {
  const salt = randomBytes(16).toString('hex');
  const digest = await derive(pin, salt, 64) as Buffer;
  return salt + ':' + digest.toString('hex');
}

export async function cashPinRequired(tx: DatabaseTransaction, organizationId: string): Promise<boolean> {
  const [row] = await tx.execute<{ cashPinRequired: boolean }>(sql`
    SELECT cash_pin_required AS "cashPinRequired"
    FROM app.organization_cash_settings WHERE organization_id = ${organizationId}`);
  return row?.cashPinRequired === true;
}

export async function checkCashCode(tx: DatabaseTransaction, organizationId: string, actorId: string,
  pin: string | null):
  Promise<'CASH_CODE_REQUIRED' | 'CASH_CODE_LOCKED' | 'CASH_CODE_INVALID' | undefined> {
  const [row] = await tx.execute<{ verifier: string; blocked: boolean }>(sql`
    SELECT v.verifier, coalesce(p.blocked_until > clock_timestamp(), false) AS blocked
    FROM private.staff_cash_pin_verifiers v
    JOIN private.staff_cash_pins p
      ON p.organization_id = v.organization_id AND p.auth_user_id = v.auth_user_id
    WHERE v.organization_id = ${organizationId} AND v.auth_user_id = ${actorId}
    FOR UPDATE OF v, p`);
  if (!row) return 'CASH_CODE_REQUIRED';
  if (pin === null) return 'CASH_CODE_REQUIRED';
  if (row.blocked) return 'CASH_CODE_LOCKED';
  const [salt, stored] = row.verifier.split(':');
  const digest = await derive(pin, salt, 64) as Buffer;
  if (!timingSafeEqual(digest, Buffer.from(stored, 'hex'))) {
    const [updated] = await tx.execute<{ locked: boolean }>(sql`
      UPDATE private.staff_cash_pins SET
        failures = CASE WHEN blocked_until IS NOT NULL THEN 1 ELSE failures + 1 END,
        blocked_until = CASE WHEN blocked_until IS NULL AND failures >= 4
          THEN clock_timestamp() + interval '15 minutes' ELSE NULL END
      WHERE organization_id = ${organizationId} AND auth_user_id = ${actorId}
      RETURNING blocked_until IS NOT NULL AS locked`);
    return updated.locked ? 'CASH_CODE_LOCKED' : 'CASH_CODE_INVALID';
  }
  await tx.execute(sql`UPDATE private.staff_cash_pins SET failures=0, blocked_until=NULL
    WHERE organization_id=${organizationId} AND auth_user_id=${actorId}
      AND (failures <> 0 OR blocked_until IS NOT NULL)`);
  return undefined;
}
