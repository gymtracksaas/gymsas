import { randomInt } from 'node:crypto';

/**
 * Cryptographically random initial credential generation (GYM-79, D13).
 *
 * Length and entropy are fixed in code: 20 characters drawn uniformly from
 * 62 alphanumerics is about 119 bits, well above the owner's "at least 16
 * random characters". The plaintext lives only in memory for the duration of
 * the Auth update and the mail send; it is never returned, logged or persisted.
 *
 * The alphabet excludes characters that mail clients, URLs and copy/paste
 * routinely mangle. At least one lowercase, one uppercase and one digit is
 * guaranteed so the value satisfies common provider strength rules.
 */

export const TEMPORARY_PASSWORD_LENGTH = 20;
export const TEMPORARY_PASSWORD_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function hasClass(value: readonly string[]): {
  lower: boolean;
  upper: boolean;
  digit: boolean;
} {
  return {
    lower: value.some((char) => char >= 'a' && char <= 'z'),
    upper: value.some((char) => char >= 'A' && char <= 'Z'),
    digit: value.some((char) => char >= '0' && char <= '9'),
  };
}

export function generateTemporaryPassword(): string {
  const alphabet = TEMPORARY_PASSWORD_ALPHABET;
  // The expected number of attempts is tiny; the bound makes a broken
  // randomness source fail fast instead of spinning.
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const chars = Array.from(
      { length: TEMPORARY_PASSWORD_LENGTH },
      () => alphabet[randomInt(alphabet.length)] as string,
    );
    const classes = hasClass(chars);
    if (classes.lower && classes.upper && classes.digit) {
      return chars.join('');
    }
  }
  throw new Error('Could not generate a temporary credential');
}

/**
 * The local bound for a user-chosen replacement password.
 *
 * The provider enforces its configured strength and leaked-password policy;
 * this is only the bound the API states explicitly so an empty or absurd value
 * is refused before any provider call. It deliberately does not invent a
 * stricter product policy than the environment configures.
 */
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 72;

export function isAcceptableNewPassword(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < MIN_PASSWORD_LENGTH || value.length > MAX_PASSWORD_LENGTH) {
    return false;
  }
  return value.trim().length > 0;
}
