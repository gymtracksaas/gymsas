/**
 * Lexical shape of a raw staff invitation token.
 *
 * UX ONLY. The NestJS invitation endpoints remain the single authority on
 * whether a token exists, is unconsumed, unrevoked, unexpired, and addressed to
 * the current confirmed account. This check exists so the browser can reject an
 * obviously broken link with a safe message instead of round-tripping garbage.
 *
 * The pattern mirrors the server's own `parseToken` guard
 * (`/^[A-Za-z0-9_-]{43}$/` — base64url, 43 chars).
 */

const INVITATION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function isLexicallyValidInvitationToken(value: unknown): value is string {
  return typeof value === "string" && INVITATION_TOKEN_PATTERN.test(value);
}
