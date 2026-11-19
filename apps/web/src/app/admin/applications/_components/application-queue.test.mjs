import test from "node:test";
import assert from "node:assert/strict";

import {
  APPLICATION_PAGE_SIZE,
  APPLICATION_STATUS_FILTERS,
  applicationQueueHref,
  canRejectApplication,
  describeApplicationStatus,
  resolvePagination,
  resolveStatusFilter,
} from "./application-queue.ts";

/**
 * The application review queue model (GYM-77).
 *
 * Pure functions only: no React, no request context, no transport. The queue
 * decides here which stored states exist, which applications may still be
 * decided and what a page window contains.
 */

test("the filter of a queue link is one of the stored states, or the pending queue", () => {
  assert.deepEqual(APPLICATION_STATUS_FILTERS, [
    "pending",
    "rejected",
    "approved",
    "all",
  ]);
  assert.equal(resolveStatusFilter("rejected"), "rejected");
  assert.equal(resolveStatusFilter("approved"), "approved");
  assert.equal(resolveStatusFilter("all"), "all");
  assert.equal(resolveStatusFilter(undefined), "pending");
  assert.equal(resolveStatusFilter("archived"), "pending");
  assert.equal(resolveStatusFilter("PENDING"), "pending");
  assert.equal(resolveStatusFilter(7), "pending");
});

test("a stored decision state is described, never invented", () => {
  assert.equal(describeApplicationStatus("pending"), "Pending review");
  assert.equal(describeApplicationStatus("rejected"), "Rejected");
  assert.equal(describeApplicationStatus("approved"), "Approved");
});

test("only a pending application may still be rejected", () => {
  assert.equal(canRejectApplication("pending"), true);
  assert.equal(canRejectApplication("rejected"), false);
  assert.equal(canRejectApplication("approved"), false);
});

test("the page window is derived from the real total", () => {
  const first = resolvePagination(60, 25, 0);
  assert.equal(first.page, 1);
  assert.equal(first.pages, 3);
  assert.equal(first.total, 60);
  assert.equal(first.from, 1);
  assert.equal(first.to, 25);
  assert.equal(first.hasPrevious, false);
  assert.equal(first.hasNext, true);

  const second = resolvePagination(60, 25, 25);
  assert.equal(second.page, 2);
  assert.equal(second.from, 26);
  assert.equal(second.to, 50);
  assert.equal(second.hasPrevious, true);
  assert.equal(second.hasNext, true);

  const last = resolvePagination(60, 25, 50);
  assert.equal(last.page, 3);
  assert.equal(last.from, 51);
  assert.equal(last.to, 60);
  assert.equal(last.hasNext, false);
});

test("an empty queue has one page and no range", () => {
  const empty = resolvePagination(0, 25, 0);
  assert.equal(empty.pages, 1);
  assert.equal(empty.from, 0);
  assert.equal(empty.to, 0);
  assert.equal(empty.hasNext, false);
  assert.equal(empty.hasPrevious, false);
});

test("a window past the last application is reported instead of silently clamped", () => {
  const beyond = resolvePagination(60, 25, 500);
  assert.equal(beyond.outOfRange, true);
  assert.equal(beyond.hasNext, false);
});

test("a malformed window falls back to the first page", () => {
  assert.equal(resolvePagination(60, 25, "abc").offset, 0);
  assert.equal(resolvePagination(60, 25, "-5").offset, 0);
  assert.equal(resolvePagination(60, 25, undefined).offset, 0);
});

test("the queue link carries the filter and only a real offset", () => {
  assert.equal(applicationQueueHref("pending", 0), "/admin/applications?status=pending");
  assert.equal(
    applicationQueueHref("rejected", 25),
    "/admin/applications?status=rejected&offset=25",
  );
});

test("the page size matches the API default window", () => {
  assert.equal(APPLICATION_PAGE_SIZE, 25);
});
