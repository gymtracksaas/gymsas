import assert from "node:assert/strict";
import test from "node:test";

import { newestFirst, notificationHref } from "./notification-items.ts";

test("an item link always opens in the gym that received it", () => {
  assert.equal(notificationHref("/dashboard", "gym-a"), "/dashboard?organization=gym-a");
  assert.equal(notificationHref("/dashboard/payments?period=today&organization=gym-b", "gym-a"), "/dashboard/payments?period=today&organization=gym-a");
});

test("announcements and items share one list, newest first", () => {
  const rows = newestFirst(
    [{ id: "a1", publishedAt: "2026-12-20T10:00:00.000Z" }, { id: "a2", publishedAt: "2026-12-18T10:00:00.000Z" }],
    [{ id: "n1", createdAt: "2026-12-21T10:00:00.000Z" }, { id: "n2", createdAt: "2026-12-19T10:00:00.000Z" }],
  );
  assert.deepEqual(rows.map((row) => [row.kind, row.item.id]), [
    ["notification", "n1"], ["announcement", "a1"], ["notification", "n2"], ["announcement", "a2"],
  ]);
});
