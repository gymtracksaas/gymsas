import { isLexicallyValidInvitationToken } from "./token.ts";

/** Versioned key: a future shape change bumps the suffix and orphans old data. */
export const PENDING_INVITATION_STORAGE_KEY = "gymtrack:pending-invitation:v1";

export function purgeLegacyPendingInvitationRecord(storage: {
  removeItem(key: string): void;
}): void {
  try {
    storage.removeItem(PENDING_INVITATION_STORAGE_KEY);
  } catch {
    return;
  }
}

/** Schema version of the stored record. */
export const PENDING_INVITATION_RECORD_VERSION = 1;

export const PENDING_INVITATION_TTL_MS = 60 * 60 * 1000;

/** Minimal synchronous Web Storage surface, so the adapter stays swappable. */
export interface PendingInvitationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PendingInvitationRecord {
  version: number;
  token: string;
  /** Epoch milliseconds when the token was captured. */
  createdAt: number;
  /** Epoch milliseconds after which the record is stale. */
  expiresAt: number;
}

export type PendingInvitationCaptureOutcome =
  | { captured: true; invitation: PendingInvitationRecord }
  | { captured: false; reason: "malformed-token" }
  | { captured: false; reason: "storage-unavailable" };

export type PendingInvitationState =
  | { status: "empty" }
  | { status: "pending"; invitation: PendingInvitationRecord }
  /** Past its TTL; already removed from storage. */
  | { status: "expired" }
  /** Missing, unparsable, wrong version, or a malformed token; already removed. */
  | { status: "unreadable" };

export interface PendingInvitationStore {
  capture(token: string): PendingInvitationCaptureOutcome;
  read(): PendingInvitationState;
  clear(): void;
  isExpired(invitation: PendingInvitationRecord, now?: number): boolean;
}

export interface CreatePendingInvitationStoreOptions {
  storage: PendingInvitationStorage;
  ttlMs?: number;
  key?: string;
  now?: () => number;
}

/** Parse a stored value defensively; anything unusable returns `null`. */
export function parsePendingInvitationRecord(raw: string | null): PendingInvitationRecord | null {
  if (!raw) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  if (record.version !== PENDING_INVITATION_RECORD_VERSION) return null;
  if (!isLexicallyValidInvitationToken(record.token)) return null;
  if (typeof record.createdAt !== "number" || !Number.isFinite(record.createdAt)) return null;
  if (typeof record.expiresAt !== "number" || !Number.isFinite(record.expiresAt)) return null;
  return {
    version: PENDING_INVITATION_RECORD_VERSION,
    token: record.token,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
  };
}

export function createPendingInvitationStore({
  storage,
  ttlMs = PENDING_INVITATION_TTL_MS,
  key = PENDING_INVITATION_STORAGE_KEY,
  now = Date.now,
}: CreatePendingInvitationStoreOptions): PendingInvitationStore {
  function isExpired(invitation: PendingInvitationRecord, at: number = now()): boolean {
    return at >= invitation.expiresAt;
  }

  return {
    capture(token: string): PendingInvitationCaptureOutcome {
      // Reject an unusable token before it can reach storage at all.
      if (!isLexicallyValidInvitationToken(token)) {
        return { captured: false, reason: "malformed-token" };
      }
      const createdAt = now();
      const invitation: PendingInvitationRecord = {
        version: PENDING_INVITATION_RECORD_VERSION,
        token,
        createdAt,
        expiresAt: createdAt + ttlMs,
      };
      try {
        storage.setItem(key, JSON.stringify(invitation));
      } catch {
        // A blocked or full storage must not break the invite flow; the app
        // simply continues with "no pending invitation".
        return { captured: false, reason: "storage-unavailable" };
      }
      return { captured: true, invitation };
    },

    read(): PendingInvitationState {
      let raw: string | null = null;
      try {
        raw = storage.getItem(key);
      } catch {
        return { status: "unreadable" };
      }
      if (raw === null) return { status: "empty" };

      const invitation = parsePendingInvitationRecord(raw);
      if (!invitation) {
        storage.removeItem(key);
        return { status: "unreadable" };
      }
      if (isExpired(invitation)) {
        storage.removeItem(key);
        return { status: "expired" };
      }
      return { status: "pending", invitation };
    },

    clear(): void {
      try {
        storage.removeItem(key);
      } catch {
        // Nothing actionable: the record is already unreachable or storage is
        // unavailable.
      }
    },

    isExpired,
  };
}
