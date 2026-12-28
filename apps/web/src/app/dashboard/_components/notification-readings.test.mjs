import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { signInForPageRender } from "../../../../test-support/page-render.mjs";
import { withNotificationReading, withReading } from "./notification-readings.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
signInForPageRender({ id: id(10), email: "staff@example.test" });
const {
  loadNotificationCount, loadNotifications, markAllNotificationsRead, markAnnouncementRead, markNotificationRead,
} = await import("./load-notifications.ts");

const message = (n, read, priority = "normal") => ({
  id: id(n), priority, title: `Annonce ${n}`, body: "Message", publishedAt: "2026-12-20T10:00:00.000Z", read,
});
const calls = [];
let respond;
beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ method: init.method ?? "GET", path: new URL(String(url)).pathname, organization: new Headers(init.headers).get("x-organization-id"),
      body: init.body && JSON.parse(String(init.body)) });
    return respond();
  };
});

test("a reading changes one announcement, the number and the banner, and can be undone", () => {
  const known = {
    context: "ctx",
    summary: { total: 25, unread: 2, important: message(1, false, "important"), refreshAfterMs: null },
    feed: { total: 25, unread: 2, items: [message(1, false, "important"), message(2, false), message(3, null)] },
  };
  const read = withReading(known, id(1), true);
  assert.equal(read.summary.unread, 1);
  assert.equal(read.summary.total, 25);
  assert.equal(read.summary.important.read, true);
  assert.deepEqual(read.feed.items.map((item) => item.read), [true, false, null]);
  assert.deepEqual(withReading(read, id(1), false), known);
  assert.equal(withReading(known, id(2), true).summary.important.read, false);
});

test("a reading keeps the number inside its limits when the list is closed or missing", () => {
  const summary = { total: 1, unread: 0, important: null, refreshAfterMs: null };
  assert.deepEqual(withReading({ context: "ctx", summary }, id(1), true).summary, summary);
  assert.equal(withReading({ context: "ctx", summary: { ...summary, unread: 1 } }, id(1), false).summary.unread, 1);
  assert.equal(withReading({ context: "ctx", summary: null, feed: null }, id(1), true).summary, null);
});

test("opening a text makes one small write for this gym", async () => {
  respond = () => Response.json({ id: id(1) });
  assert.equal(await markAnnouncementRead(id(5), null, id(1)), true);
  assert.deepEqual(calls, [{ method: "POST", path: `/announcements/${id(1)}/read`, organization: id(5), body: { read: true } }]);
});

test("an unsaved or unconfirmed reading is reported as not saved", async () => {
  for (const answer of [Response.json({}, { status: 503 }), Response.json({}, { status: 404 }), Response.json({ id: id(2) }), Response.json(null)]) {
    respond = () => answer;
    assert.equal(await markAnnouncementRead(id(5), null, id(1)), false);
  }
  calls.length = 0;
  assert.equal(await markAnnouncementRead(id(5), "other-session", id(1)), false);
  assert.equal(await markAnnouncementRead(id(5), null, "../staff"), false);
  assert.equal(calls.length, 0);
});

test("the bell refuses an answer without a usable unread number or reading state", async () => {
  const feed = { total: 2, unread: 1, importantAnnouncement: message(1, false, "important"), items: [message(1, false, "important"), message(2, null)] };
  respond = () => Response.json(feed);
  const loaded = await loadNotifications(id(5), null);
  assert.equal(loaded.unread, 1);
  assert.equal(loaded.important.read, false);
  assert.deepEqual(loaded.items.map((item) => item.read), [false, null]);
  for (const invalid of [{ ...feed, unread: undefined }, { ...feed, unread: 3 }, { ...feed, unread: -1 },
    { ...feed, items: [message(1, false), message(2, undefined)] }, { ...feed, importantAnnouncement: message(1, "no", "important") }]) {
    respond = () => Response.json(invalid);
    assert.equal(await loadNotifications(id(5), null), null);
  }
  respond = () => Response.json({ total: 2, unread: 0, importantAnnouncement: null });
  assert.equal((await loadNotificationCount(id(5), null)).unread, 0);
  respond = () => Response.json({ total: 2, importantAnnouncement: null });
  assert.equal(await loadNotificationCount(id(5), null), null);
});

const item = (n, read) => ({
  id: id(n), message: `Avis ${n}`, link: "/dashboard/members", createdAt: "2026-12-21T10:00:00.000Z", read,
});

test("opening an item changes only that item and its own number, and can be undone", () => {
  const known = {
    context: "ctx",
    summary: { total: 1, unread: 1, unreadNotifications: 2, important: null, refreshAfterMs: null },
    feed: { items: [message(1, false)], notifications: { items: [item(1, false), item(2, false)], hasMore: false, asOf: null } },
  };
  const read = withNotificationReading(known, id(1), true);
  assert.equal(read.summary.unreadNotifications, 1);
  assert.equal(read.summary.unread, 1);
  assert.equal(read.feed.items[0].read, false);
  assert.deepEqual(read.feed.notifications.items.map(({ read: state }) => state), [true, false]);
  assert.deepEqual(withNotificationReading(read, id(1), false), known);
  assert.equal(withNotificationReading({ context: "ctx", summary: null, feed: null }, id(1), true).feed, null);
});

test("an item and the whole list are marked with one small write each", async () => {
  respond = () => Response.json({ id: id(1) });
  assert.equal(await markNotificationRead(id(5), null, id(1)), true);
  const until = "2026-12-21T11:00:00.000Z";
  respond = () => Response.json({ until });
  assert.equal(await markAllNotificationsRead(id(5), null, until), true);
  assert.deepEqual(calls, [
    { method: "POST", path: `/notifications/${id(1)}/read`, organization: id(5), body: { read: true } },
    { method: "POST", path: "/notifications/read-all", organization: id(5), body: { until } },
  ]);
  respond = () => Response.json({ until: "2026-12-21T12:00:00.000Z" });
  assert.equal(await markAllNotificationsRead(id(5), null, until), false);
  calls.length = 0;
  assert.equal(await markAllNotificationsRead(id(5), null, "today"), false);
  assert.equal(await markAllNotificationsRead(id(5), "other-session", until), false);
  assert.equal(calls.length, 0);
});

test("the bell reads items when the API sends them and works with an API that does not", async () => {
  const feed = { total: 0, unread: 0, importantAnnouncement: null, items: [] };
  const notifications = { items: [item(1, false)], hasMore: false, asOf: "2026-12-21T11:00:00.000Z" };
  respond = () => Response.json({ ...feed, unreadNotifications: 1, notifications });
  const loaded = await loadNotifications(id(5), null);
  assert.equal(loaded.unreadNotifications, 1);
  assert.deepEqual(loaded.notifications, notifications);
  respond = () => Response.json(feed);
  const older = await loadNotifications(id(5), null);
  assert.equal(older.unreadNotifications, 0);
  assert.deepEqual(older.notifications, { items: [], hasMore: false, asOf: null });
  for (const invalid of [
    { ...feed, unreadNotifications: -1, notifications },
    { ...feed, notifications: { ...notifications, asOf: "now" } },
    { ...feed, notifications: { ...notifications, items: [{ ...item(1, false), read: null }] } },
    { ...feed, notifications: { ...notifications, items: [{ ...item(1, false), link: "https://example.test/dashboard" }] } },
    { ...feed, notifications: { ...notifications, items: [{ ...item(1, false), link: "//example.test" }] } },
  ]) {
    respond = () => Response.json(invalid);
    assert.equal(await loadNotifications(id(5), null), null);
  }
});
