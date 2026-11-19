/**
 * Technical retry key for one submission attempt.
 *
 * The key is not a business identifier and carries no applicant data. It is
 * reused only while the exact same payload is retried (for example after a
 * timeout), so the API can collapse the retry without silently merging two
 * different requests.
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isIdempotencyKey(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function fallbackUuid(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return fallbackUuid();
}

/** Same normalized payload means a retry may reuse the key. */
export function payloadFingerprint(values: {
  fullName: string;
  email: string;
  phone: string;
  gymName: string;
}): string {
  return JSON.stringify([values.fullName, values.email, values.phone, values.gymName]);
}
