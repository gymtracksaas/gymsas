import { createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_TIMEOUT_COOKIE = "gymtrack-session-timeout";
export const IDLE_TIMEOUT_MS = 60 * 60 * 1000;
export const ABSOLUTE_TIMEOUT_MS = 8 * 60 * 60 * 1000;
export const SESSION_COOKIE_RETENTION_SECONDS = 30 * 24 * 60 * 60;

export interface SessionTimeoutState {
  sessionId: string;
  startedAt: number;
  lastActivityAt: number;
}

function signingKey(): string {
  const key = process.env.GYMTRACK_SESSION_SIGNING_KEY?.trim();
  if (!key || Buffer.byteLength(key) < 32) throw new Error("GYMTRACK_SESSION_SIGNING_KEY must contain at least 32 bytes.");
  return key;
}

function signature(payload: string): Buffer {
  return createHmac("sha256", signingKey()).update(payload).digest();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function encodeSessionTimeout(state: SessionTimeoutState): string {
  const payload = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${payload}.${signature(payload).toString("base64url")}`;
}

export function decodeSessionTimeout(value: string | undefined): SessionTimeoutState | null {
  if (!value) return null;
  try {
    const [payload, encodedSignature, extra] = value.split(".");
    if (!payload || !encodedSignature || extra !== undefined) return null;
    const actual = Buffer.from(encodedSignature, "base64url");
    const expected = signature(payload);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const parsed: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!isRecord(parsed) || typeof parsed.sessionId !== "string" || parsed.sessionId.length === 0 ||
      typeof parsed.startedAt !== "number" || !Number.isSafeInteger(parsed.startedAt) ||
      typeof parsed.lastActivityAt !== "number" || !Number.isSafeInteger(parsed.lastActivityAt)) return null;
    return { sessionId: parsed.sessionId, startedAt: parsed.startedAt, lastActivityAt: parsed.lastActivityAt };
  } catch {
    return null;
  }
}

export function sessionTimeoutExpired(state: SessionTimeoutState, sessionId: string, now = Date.now()): boolean {
  return state.sessionId !== sessionId || state.startedAt > now || state.lastActivityAt > now ||
    now - state.startedAt >= ABSOLUTE_TIMEOUT_MS || now - state.lastActivityAt >= IDLE_TIMEOUT_MS;
}

export function sessionTimeoutRemaining(state: SessionTimeoutState, now = Date.now()) {
  return {
    idleMs: Math.max(0, IDLE_TIMEOUT_MS - (now - state.lastActivityAt)),
    absoluteMs: Math.max(0, ABSOLUTE_TIMEOUT_MS - (now - state.startedAt)),
  };
}

export const RETURN_COOKIE = "gymtrack-session-return";

function returnSignature(userId: string, path: string, expires: number) {
  return signature(JSON.stringify(["resume", userId, path, expires])).toString("base64url");
}

export function signReturn(userId: string, path: string) {
  const expires = Date.now() + 600_000;
  return [expires, returnSignature(userId, path, expires), path].join(".");
}

export function verifyReturn(userId: string, value: string) {
  const [timestamp, mac, path, extra] = value.split(".");
  const expires = Number(timestamp);
  if (!path || extra !== undefined || !Number.isSafeInteger(expires) || expires <= Date.now()) return null;
  const expected = Buffer.from(returnSignature(userId, path, expires));
  const supplied = Buffer.from(mac);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied) ? path : null;
}
