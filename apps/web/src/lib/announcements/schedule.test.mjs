import test from "node:test";
import assert from "node:assert/strict";

import { ANNOUNCEMENT_POLL_INTERVAL_MS, ANNOUNCEMENT_RETRY_INTERVAL_MS, nextAnnouncementRefreshAt } from "./schedule.ts";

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

test("degraded delivery uses the poll interval and an earlier expiry", () => {
  const synced = { at: now, failed: false };
  assert.equal(ANNOUNCEMENT_POLL_INTERVAL_MS, 300_000);
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: null, live: false }), now + ANNOUNCEMENT_POLL_INTERVAL_MS);
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: now + 5_000, live: false }), now + 5_000);
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: now + 600_000, live: false }), now + ANNOUNCEMENT_POLL_INTERVAL_MS);
});

test("a failed read retries after one minute whether or not delivery is live", () => {
  const synced = { at: now, failed: true };
  assert.equal(ANNOUNCEMENT_RETRY_INTERVAL_MS, 60_000);
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: null, live: true }), now + ANNOUNCEMENT_RETRY_INTERVAL_MS);
  assert.equal(nextAnnouncementRefreshAt({ now, synced, expiresAt: null, live: false }), now + ANNOUNCEMENT_RETRY_INTERVAL_MS);
});
