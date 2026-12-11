import test from "node:test";
import assert from "node:assert/strict";

import {
  createPendingInvitationStore,
  parsePendingInvitationRecord,
  purgeLegacyPendingInvitationRecord,
  PENDING_INVITATION_RECORD_VERSION,
  PENDING_INVITATION_STORAGE_KEY,
  PENDING_INVITATION_TTL_MS,
} from "./pending-invitation-store.ts";
import { isLexicallyValidInvitationToken } from "./token.ts";

const TOKEN = "Ab9_-".repeat(8) + "abc"; // 43 base64url chars
const OTHER_TOKEN = "Z".repeat(43);

/** In-memory stand-in for `window.localStorage`. */
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function storeWith({ now = 1_000_000, ttlMs, storage = memoryStorage() } = {}) {
  return {
    storage,
    store: createPendingInvitationStore({
      storage,
      ttlMs,
      now: () => now,
    }),
  };
}

test("the lexical token shape mirrors the server guard", () => {
  assert.equal(isLexicallyValidInvitationToken(TOKEN), true);
  assert.equal(isLexicallyValidInvitationToken("a".repeat(43)), true);
  assert.equal(isLexicallyValidInvitationToken("a".repeat(42)), false);
  assert.equal(isLexicallyValidInvitationToken("a".repeat(44)), false);
  assert.equal(isLexicallyValidInvitationToken(`${"a".repeat(42)}+`), false);
  assert.equal(isLexicallyValidInvitationToken(`${"a".repeat(42)}/`), false);
  assert.equal(isLexicallyValidInvitationToken(`${"a".repeat(42)}=`), false);
  assert.equal(isLexicallyValidInvitationToken(`${"a".repeat(42)}%`), false);
  assert.equal(isLexicallyValidInvitationToken(""), false);
  assert.equal(isLexicallyValidInvitationToken(undefined), false);
  assert.equal(isLexicallyValidInvitationToken(null), false);
  assert.equal(isLexicallyValidInvitationToken(12345), false);
});

test("the storage key is namespaced and versioned", () => {
  assert.match(PENDING_INVITATION_STORAGE_KEY, /^gymtrack:pending-invitation:v\d+$/);
});

test("capture persists a versioned record with an explicit created timestamp and TTL", () => {
  const { storage, store } = storeWith({ now: 5_000 });
  const outcome = store.capture(TOKEN);
  assert.equal(outcome.captured, true);
  assert.equal(outcome.invitation.version, PENDING_INVITATION_RECORD_VERSION);
  assert.equal(outcome.invitation.token, TOKEN);
  assert.equal(outcome.invitation.createdAt, 5_000);
  assert.equal(outcome.invitation.expiresAt, 5_000 + PENDING_INVITATION_TTL_MS);
  assert.deepEqual(storage.map.get(PENDING_INVITATION_STORAGE_KEY), JSON.stringify(outcome.invitation));
});

test("read returns the captured invitation and is idempotent", () => {
  const { store } = storeWith();
  store.capture(TOKEN);
  const first = store.read();
  const second = store.read();
  assert.equal(first.status, "pending");
  assert.equal(second.status, "pending");
  assert.equal(first.invitation.token, TOKEN);
  assert.equal(second.invitation.token, TOKEN);
});

test("an expired record reports expired and is removed from storage", () => {
  const { storage, store } = storeWith({ now: 1_000, ttlMs: 500 });
  store.capture(TOKEN);
  const late = createPendingInvitationStore({ storage, ttlMs: 500, now: () => 1_600 });
  const state = late.read();
  assert.equal(state.status, "expired");
  assert.equal(storage.map.has(PENDING_INVITATION_STORAGE_KEY), false, "stale state must be removed");
  assert.equal(late.read().status, "empty");
});

test("a record exactly at its expiry boundary is treated as expired", () => {
  const { storage, store } = storeWith({ now: 0, ttlMs: 100 });
  store.capture(TOKEN);
  const atBoundary = createPendingInvitationStore({ storage, ttlMs: 100, now: () => 100 });
  assert.equal(atBoundary.read().status, "expired");
});

test("isExpired() is available directly for a known record", () => {
  const { storage, store } = storeWith({ now: 0, ttlMs: 100 });
  const { invitation } = store.capture(TOKEN);
  assert.equal(store.isExpired(invitation, 99), false);
  assert.equal(store.isExpired(invitation, 100), true);
  assert.equal(createPendingInvitationStore({ storage }).isExpired(invitation, 1_000), true);
});

test("a malformed stored value is rejected and removed", () => {
  const cases = {
    "not json": "definitely not json",
    "array": JSON.stringify([TOKEN]),
    "null": "null",
    "wrong version": JSON.stringify({ version: 99, token: TOKEN, createdAt: 1, expiresAt: 9e15 }),
    "missing version": JSON.stringify({ token: TOKEN, createdAt: 1, expiresAt: 9e15 }),
    "malformed token": JSON.stringify({ version: 1, token: "short", createdAt: 1, expiresAt: 9e15 }),
    "non-numeric createdAt": JSON.stringify({ version: 1, token: TOKEN, createdAt: "1", expiresAt: 9e15 }),
    "non-finite expiresAt": JSON.stringify({ version: 1, token: TOKEN, createdAt: 1, expiresAt: null }),
    "empty object": "{}",
  };
  for (const [label, raw] of Object.entries(cases)) {
    const storage = memoryStorage({ [PENDING_INVITATION_STORAGE_KEY]: raw });
    const store = createPendingInvitationStore({ storage, now: () => 10 });
    const state = store.read();
    assert.equal(state.status, "unreadable", label);
    assert.equal(storage.map.has(PENDING_INVITATION_STORAGE_KEY), false, `${label} must be removed`);
  }
});

test("parsePendingInvitationRecord returns null for anything unusable", () => {
  assert.equal(parsePendingInvitationRecord(null), null);
  assert.equal(parsePendingInvitationRecord(""), null);
  assert.equal(parsePendingInvitationRecord("{"), null);
  assert.deepEqual(
    parsePendingInvitationRecord(
      JSON.stringify({ version: 1, token: TOKEN, createdAt: 5, expiresAt: 10 }),
    ),
    { version: 1, token: TOKEN, createdAt: 5, expiresAt: 10 },
  );
});

test("capture refuses a lexically invalid token and never writes it to storage", () => {
  const { storage, store } = storeWith();
  for (const bad of ["", "short", "a".repeat(44), "a".repeat(42) + "+", "a".repeat(43) + "/"]) {
    const outcome = store.capture(bad);
    assert.deepEqual(outcome, { captured: false, reason: "malformed-token" }, bad);
    assert.equal(storage.map.has(PENDING_INVITATION_STORAGE_KEY), false, bad);
  }
});

test("clear removes the record and later reads report empty", () => {
  const { storage, store } = storeWith();
  store.capture(TOKEN);
  store.clear();
  assert.equal(storage.map.has(PENDING_INVITATION_STORAGE_KEY), false);
  assert.equal(store.read().status, "empty");
  // Clearing twice is a no-op, not an error.
  store.clear();
  assert.equal(store.read().status, "empty");
});

test("a re-capture replaces the previous token and restarts the TTL", () => {
  const storage = memoryStorage();
  let now = 1_000;
  const store = createPendingInvitationStore({ storage, ttlMs: 100, now: () => now });
  store.capture(TOKEN);
  now = 1_090;
  const replaced = store.capture(OTHER_TOKEN);
  assert.equal(replaced.captured, true);
  assert.equal(replaced.invitation.token, OTHER_TOKEN);
  assert.equal(replaced.invitation.createdAt, 1_090);
  assert.equal(store.read().status, "pending");
  assert.equal(store.read().invitation.token, OTHER_TOKEN);
});

test("a valid token whose storage write is refused reports storage-unavailable, never malformed", () => {
  const hostile = {
    getItem() {
      throw new Error("storage blocked");
    },
    setItem() {
      throw new Error("storage blocked");
    },
    removeItem() {
      throw new Error("storage blocked");
    },
  };
  const store = createPendingInvitationStore({ storage: hostile, now: () => 1 });
  const outcome = store.capture(TOKEN);
  assert.deepEqual(outcome, { captured: false, reason: "storage-unavailable" });
  assert.equal(JSON.stringify(outcome).includes(TOKEN), false);
  assert.equal(store.read().status, "unreadable");
  assert.doesNotThrow(() => store.clear());
});

test("a second tab sharing the same storage reads and clears the pending invitation", () => {
  const storage = memoryStorage();
  const firstTab = createPendingInvitationStore({ storage, now: () => 1_000 });
  const secondTab = createPendingInvitationStore({ storage, now: () => 1_000 });
  firstTab.capture(TOKEN);
  assert.equal(secondTab.read().status, "pending");
  assert.equal(secondTab.read().invitation.token, TOKEN);
  secondTab.clear();
  assert.equal(firstTab.read().status, "empty");
});

test("purge removes only the legacy pending-invitation key", () => {
  const storage = memoryStorage({
    [PENDING_INVITATION_STORAGE_KEY]: JSON.stringify({
      version: 1,
      token: TOKEN,
      createdAt: 1,
      expiresAt: 9e15,
    }),
    "unrelated-key": "keep-me",
  });
  purgeLegacyPendingInvitationRecord(storage);
  assert.equal(storage.map.has(PENDING_INVITATION_STORAGE_KEY), false);
  assert.equal(storage.map.get("unrelated-key"), "keep-me");
  assert.equal(JSON.stringify([...storage.map.values()]).includes(TOKEN), false);
});

test("purge never reads or writes values and tolerates a refused removal", () => {
  const calls = [];
  const storage = {
    getItem(key) {
      calls.push(`get:${key}`);
      return null;
    },
    setItem(key) {
      calls.push(`set:${key}`);
    },
    removeItem(key) {
      calls.push(`remove:${key}`);
      throw new Error("storage blocked");
    },
  };
  assert.doesNotThrow(() => purgeLegacyPendingInvitationRecord(storage));
  assert.deepEqual(calls, [`remove:${PENDING_INVITATION_STORAGE_KEY}`]);
});

test("the store never leaves a token in any other key", () => {
  const { storage, store } = storeWith();
  store.capture(TOKEN);
  assert.deepEqual([...storage.map.keys()], [PENDING_INVITATION_STORAGE_KEY]);
  const stored = storage.map.get(PENDING_INVITATION_STORAGE_KEY);
  assert.equal(stored.includes(TOKEN), true, "the record must actually hold the token to work");
  store.clear();
  assert.equal(JSON.stringify([...storage.map.values()]).includes(TOKEN), false);
});
