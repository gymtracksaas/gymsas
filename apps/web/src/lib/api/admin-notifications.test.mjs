import assert from "node:assert/strict";
import test from "node:test";

import { AdminContractError } from "./admin-client.ts";
import {
  listAdminNotifications, markAdminNotificationRead, markAllAdminNotificationsRead, normalizeAdminNotifications,
} from "./admin-notifications.ts";

const page = {
  unread: 1, hasMore: false, asOf: "2026-12-21T11:00:00.000Z",
  items: [{ id: "item-1", message: "New request", link: "/admin/applications", createdAt: "2026-12-21T10:00:00.000Z", read: false }],
};

function api(answer) {
  const calls = [];
  return {
    calls,
    resolveAuth: async () => ({ user: { id: "admin-1" }, accessToken: "token" }),
    fetcher: async (url, init = {}) => {
      calls.push({ method: init.method ?? "GET", path: new URL(String(url)).pathname, body: init.body && JSON.parse(String(init.body)) });
      return Response.json(answer);
    },
  };
}

test("the admin list keeps only the expected fields", () => {
  assert.deepEqual(normalizeAdminNotifications({ ...page, items: [{ ...page.items[0], eventKey: "private" }] }), page);
});

test("the admin list refuses an unusable answer", () => {
  const item = page.items[0];
  for (const invalid of [
    null, { ...page, unread: -1 }, { ...page, unread: undefined }, { ...page, hasMore: "no" }, { ...page, asOf: "now" }, { ...page, items: null },
    { ...page, items: [{ ...item, link: "/dashboard" }] }, { ...page, items: [{ ...item, link: "https://example.test/admin" }] },
    { ...page, items: [{ ...item, read: null }] }, { ...page, items: [{ ...item, message: "" }] },
  ]) assert.throws(() => normalizeAdminNotifications(invalid), AdminContractError);
});

test("the admin bell reads once and writes once per action", async () => {
  process.env.NEXT_PUBLIC_API_URL ??= "https://api.example.test";
  const { calls, ...dependencies } = api(page);
  assert.equal((await listAdminNotifications(dependencies)).unread, 1);
  await markAdminNotificationRead("item-1", dependencies);
  await markAllAdminNotificationsRead(page.asOf, dependencies);
  assert.deepEqual(calls, [
    { method: "GET", path: "/v1/admin/notifications", body: undefined },
    { method: "POST", path: "/v1/admin/notifications/item-1/read", body: undefined },
    { method: "POST", path: "/v1/admin/notifications/read-all", body: { until: page.asOf } },
  ]);
});
