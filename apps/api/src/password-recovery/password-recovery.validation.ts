import { isAcceptableNewPassword } from '../credentials/temporary-password.js';
import { email } from '../customer-domain/validation/scalars.js';
import { PasswordRecoveryError } from './password-recovery.contract.js';

const SECRET_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
const PROVIDER_PASSWORD_MAX_BYTES = 72;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fields(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(body) || Object.keys(body).some((key) => !allowed.includes(key))) {
    throw new PasswordRecoveryError('VALIDATION_ERROR');
  }
  return body;
}

export function parseRecoveryRequest(body: unknown): string {
  const { email: candidate } = fields(body, ['email']);
  try {
    return email(candidate).toLowerCase();
  } catch {
    throw new PasswordRecoveryError('VALIDATION_ERROR');
  }
}

export function parseRecoveryCompletion(body: unknown): {
  secret: string;
  newPassword: string;
} {
  const { secret, newPassword } = fields(body, ['secret', 'newPassword']);
  if (typeof secret !== 'string' || !SECRET_PATTERN.test(secret)) {
    throw new PasswordRecoveryError('LINK_INVALID');
  }
  if (
    !isAcceptableNewPassword(newPassword) ||
    Buffer.byteLength(newPassword, 'utf8') > PROVIDER_PASSWORD_MAX_BYTES
  ) {
    throw new PasswordRecoveryError('PASSWORD_POLICY_REJECTED');
  }
  return { secret, newPassword };
}
