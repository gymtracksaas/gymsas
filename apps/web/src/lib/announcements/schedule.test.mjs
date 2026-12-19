import test from "node:test";
import assert from "node:assert/strict";

import { createAnnouncementRead, ANNOUNCEMENT_POLL_INTERVAL_MS, nextAnnouncementRefreshAt } from "./schedule.ts";

const now = 1_000_000;

test("an unsynchronized summary refreshes immediately", () => {
  assert.equal(nextAnnouncementRefreshAt({ now, synced: null, expiresAt: null, live: true }), now);
  assert.equal(nextAnnouncementRefreshAt({ now, synced: null, expiresAt: null, live: false }), now);
});

test("live delivery schedules nothing without an expiry and wakes only at the expiry", () => {
  const synced = { at: now - 120_000, failed: false };
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: null, live: true }), null);
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: now + 3_600_000, live: true }), now + 3_600_000);
});

test("degraded delivery keeps the 60 second freshness poll and an earlier expiry", () => {
  const synced = { at: now, failed: false };
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: null, live: false }), now + ANNOUNCEMENT_POLL_INTERVAL_MS);
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: now + 5_000, live: false }), now + 5_000);
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: now + 600_000, live: false }), now + ANNOUNCEMENT_POLL_INTERVAL_MS);
});

test("a failed read retries on the poll interval even while live", () => {
  const synced = { at: now, failed: true };
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: null, live: true }), now + ANNOUNCEMENT_POLL_INTERVAL_MS);
});

test("overlapping notification reads share only the in-flight result until invalidation", async () => {
  const reader = createAnnouncementRead();
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const old = reader.read(() => first.promise);
  assert.equal(reader.read(() => assert.fail("duplicate")), old);
  reader.reset();
  const fresh = reader.read(() => second.promise);
  first.resolve(1);
  assert.equal(await old, 1);
  assert.equal(reader.read(() => assert.fail("stale cleanup")), fresh);
  second.resolve(2);
  assert.equal(await fresh, 2);
  assert.equal(await reader.read(async () => 3), 3);
});
