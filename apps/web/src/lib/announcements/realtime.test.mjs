import test from "node:test";
import assert from "node:assert/strict";

import { announcementRealtimeTopic, createAnnouncementRealtimeManager } from "./realtime-manager.ts";

function createHarness(canReconnect = () => true) {
  let revision = "rev-a";
  let userId = "USER-A";
  let token = "token-a";
  let clock = 10_000;
  const revisionListeners = new Set();
  const resumeListeners = new Set();
  const createdChannels = [];
  const removedChannels = [];
  const setAuthTokens = [];
  let authChangeCallback = null;
  let shouldFailSetAuth = false;
  const timers = new Map();
  let nextTimerId = 1;

  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: token && userId ? { access_token: token, user: { id: userId } } : null } }),
      onAuthStateChange(cb) {
        authChangeCallback = cb;
        return { data: { subscription: { unsubscribe() { authChangeCallback = null; } } } };
      },
    },
    realtime: {
      setAuth: async (nextToken) => {
        if (shouldFailSetAuth) throw new Error("setAuth failed");
        setAuthTokens.push(nextToken);
      },
    },
    channel(topic, options) {
      const record = { topic, options, onBroadcast: null, onStatus: null };
      const ch = {
        topic,
        on(_type, _filter, cb) {
          record.onBroadcast = cb;
          return ch;
        },
        subscribe(cb) {
          record.onStatus = cb;
          return ch;
        },
      };
      record.channel = ch;
      createdChannels.push(record);
      return ch;
    },
    removeChannel: async (ch) => {
      removedChannels.push(ch);
    },
  };

  const manager = createAnnouncementRealtimeManager({
    enabled: () => true,
    canReconnect,
    getClient: () => supabase,
    getSessionRevision: () => revision,
    observeRevision: (cb) => {
      revisionListeners.add(cb);
      return () => revisionListeners.delete(cb);
    },
    observeResume: (cb) => {
      resumeListeners.add(cb);
      return () => resumeListeners.delete(cb);
    },
    now: () => clock,
    setTimer: (fn, delay) => {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
    coalesceMs: 250,
    releaseGraceMs: 1_000,
  });

  function switchSession(nextRevision, nextUserId, nextToken) {
    revision = nextRevision;
    userId = nextUserId;
    token = nextToken;
    for (const cb of [...revisionListeners]) cb();
  }

  function flushTimers() {
    for (const [id, entry] of [...timers.entries()]) {
      timers.delete(id);
      entry.fn();
    }
  }

  async function flushMicrotasks() {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  }

  return {
    manager,
    createdChannels,
    removedChannels,
    setAuthTokens,
    timers,
    switchSession,
    flushTimers,
    flushMicrotasks,
    advance: (ms) => { clock += ms; },
    failSetAuth: (value) => { shouldFailSetAuth = value; },
    emitAuthChange: (event, nextToken) => { authChangeCallback?.(event, nextToken ? { access_token: nextToken } : null); },
    emitResume: () => { for (const cb of [...resumeListeners]) cb(); },
  };
}

test("subscribes to per-(org, user) private topic and disposes immediately on session change", async () => {
  const h = createHarness();
  const statusesA = [];
  let invalidationsA = 0;

  const stopA = h.manager.subscribe("ORG-1", "rev-a", () => { invalidationsA += 1; }, (d, at) => statusesA.push([d, at]));
  await h.flushMicrotasks();

  assert.equal(h.createdChannels.length, 1);
  assert.equal(h.createdChannels[0].topic, announcementRealtimeTopic("ORG-1", "USER-A"));
  assert.deepEqual(h.createdChannels[0].options, { config: { private: true } });

  h.createdChannels[0].onStatus("SUBSCRIBED");
  assert.deepEqual(statusesA.at(-1), ["live", 10_000]);

  h.createdChannels[0].onBroadcast();
  assert.equal(h.timers.size, 1, "invalidation is coalesced");

  h.switchSession("rev-b", "USER-B", "token-b");
  assert.equal(h.removedChannels.length, 1, "old channel removed immediately without grace period");
  assert.equal(h.manager.activeCount(), 0);
  h.flushTimers();
  assert.equal(invalidationsA, 0, "pending invalidation from old session was cancelled");
  stopA();

  const statusesB = [];
  const stopB = h.manager.subscribe("ORG-1", "rev-b", () => {}, (d, at) => statusesB.push([d, at]));
  await h.flushMicrotasks();
  assert.equal(h.createdChannels.length, 2, "new session establishes fresh channel handshake");
  assert.equal(h.createdChannels[1].topic, announcementRealtimeTopic("ORG-1", "USER-B"));
  stopB();
  h.manager.closeAll();
});

test("keeps release grace period for same-session remounts and delegates reconnect reconciliation to delivery status", async () => {
  const h = createHarness();
  let invalidations = 0;
  const statuses = [];
  const stop1 = h.manager.subscribe("ORG-1", "rev-a", () => { invalidations += 1; }, (d, at) => statuses.push([d, at]));
  await h.flushMicrotasks();
  h.createdChannels[0].onStatus("SUBSCRIBED");
  assert.deepEqual(statuses.at(-1), ["live", 10_000]);

  stop1();
  assert.equal(h.removedChannels.length, 0, "same-session unmount waits for grace period");
  assert.equal(h.manager.activeCount(), 1);

  const stop2 = h.manager.subscribe("ORG-1", "rev-a", () => { invalidations += 1; }, (d, at) => statuses.push([d, at]));
  assert.equal(h.createdChannels.length, 1, "same-session remount reuses live subscription");
  assert.deepEqual(statuses.at(-1), ["live", 10_000], "remount receives original connectedAt");

  h.advance(5_000);
  h.createdChannels[0].onStatus("CLOSED");
  assert.deepEqual(statuses.at(-1), ["degraded", 10_000]);
  assert.equal(h.manager.activeCount(), 1, "transient disconnect keeps subscription alive for automatic reconnect");
  assert.equal(h.removedChannels.length, 1, "failed channel is removed before backoff reconnect");
  assert.deepEqual([...h.timers.values()].map((t) => t.delay), [2_000], "first reconnect uses 2s backoff");

  h.flushTimers();
  await h.flushMicrotasks();
  assert.equal(h.createdChannels.length, 2, "backoff timer opens a fresh channel without manual resubscribe");

  h.createdChannels[1].onStatus("CHANNEL_ERROR");
  assert.deepEqual([...h.timers.values()].map((t) => t.delay), [4_000], "second reconnect doubles backoff to 4s");

  h.emitResume();
  await h.flushMicrotasks();
  assert.equal(h.createdChannels.length, 3, "online/visibility resume reconnects immediately");
  assert.equal(h.timers.size, 0, "resume cancels pending backoff timer");

  h.createdChannels[2].onStatus("SUBSCRIBED");
  assert.deepEqual(statuses.at(-1), ["live", 15_000], "automatic reconnect advances connectedAt for single bell reconciliation");
  h.flushTimers();
  assert.equal(invalidations, 0, "reconnect does not schedule a duplicate coalesced invalidation");

  h.createdChannels[2].onBroadcast();
  h.flushTimers();
  assert.equal(invalidations, 1, "broadcast events still trigger coalesced invalidation");

  stop2();
  h.flushTimers();
  assert.equal(h.removedChannels.length, 3, "channel released after grace timer expires");
  assert.equal(h.manager.activeCount(), 0);
});

test("refreshes realtime auth token on TOKEN_REFRESHED and evicts failed setAuth attempts", async () => {
  const h = createHarness();
  h.failSetAuth(true);
  const stop1 = h.manager.subscribe("ORG-1", "rev-a", () => {}, () => {});
  await h.flushMicrotasks();
  assert.equal(h.manager.activeCount(), 0);
  stop1();

  h.failSetAuth(false);
  const stop2 = h.manager.subscribe("ORG-1", "rev-a", () => {}, () => {});
  await h.flushMicrotasks();
  assert.equal(h.manager.activeCount(), 1);
  h.emitAuthChange("TOKEN_REFRESHED", "refreshed-token");
  assert.deepEqual(h.setAuthTokens, ["token-a", "refreshed-token"]);
  stop2();
  h.manager.closeAll();
});

test("hidden tabs defer failed joins until a visible resume", async () => {
  let visible = true;
  const h = createHarness(() => visible);
  h.manager.subscribe("ORG-1", "rev-a", () => {}, () => {});
  await h.flushMicrotasks();
  h.createdChannels[0].onStatus("CHANNEL_ERROR");
  visible = false;
  h.flushTimers();
  h.emitResume();
  await h.flushMicrotasks();
  assert.equal(h.createdChannels.length, 1);
  assert.equal(h.timers.size, 0);
  visible = true;
  h.emitResume();
  await h.flushMicrotasks();
  assert.equal(h.createdChannels.length, 2);
  visible = false;
  h.createdChannels[1].onStatus("CHANNEL_ERROR");
  assert.equal(h.timers.size, 0);
  h.manager.closeAll();
  visible = true;
  h.emitResume();
  await h.flushMicrotasks();
  assert.equal(h.createdChannels.length, 2);
});
