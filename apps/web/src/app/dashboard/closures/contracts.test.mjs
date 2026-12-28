import assert from "node:assert/strict";
import test from "node:test";

import {
  closureDatesLabel,
  closureDetailResponse,
  closureExtendResponse,
  closureListResponse,
  closurePreviewResponse,
  closureSummaryFromDetail,
  closureUndoResponse,
  memberCountLabel,
} from "./contracts.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const previewCandidate = {
  membershipId: id(10), name: "Amina Idrissi", memberCode: 124,
  currentEndDate: "2026-04-30", lostDays: 5, newEndDate: "2026-05-05",
  movedCount: 0, movedStartDate: null, movedEndDate: null, skipReason: null,
};
const candidate = {
  ...previewCandidate, memberId: id(11), firstName: "Amina", phone: "+212612345678",
};
const closure = {
  id: id(20), organizationId: id(1), siteId: id(2), siteName: "Centre",
  startsOn: "2026-02-10", endsOn: "2026-02-14", reason: "Travaux",
  createdAt: "2026-02-01T10:00:00.000Z", createdByAuthUserId: id(99),
};
const detail = {
  closure, closureDays: 5, concernedCount: 1, limit: 25, offset: 0, hasMore: false,
  activeExtensionCount: 0, undoneExtensionCount: 0,
  candidates: [{ ...candidate, alreadyExtended: false, extensionStatus: null, extensionId: null }],
};
const change = {
  membershipId: id(10), extensionId: id(30), memberId: id(11), name: "Amina Idrissi",
  beforeStartDate: "2026-04-30", afterStartDate: "2026-04-30",
  beforeEndDate: "2026-04-30", afterEndDate: "2026-05-05", lostDays: 5,
  periods: [{
    periodId: id(40),
    before: { startsOn: "2026-04-01", endsOnExclusive: "2026-05-01", dueDate: "2026-04-01" },
    after: { startsOn: "2026-04-06", endsOnExclusive: "2026-05-06", dueDate: "2026-04-06" },
  }],
};

test("a preview and its candidates are accepted only in the agreed shape", () => {
  const preview = {
    siteId: id(2), siteName: "Centre", startsOn: "2026-02-10", endsOn: "2026-02-14",
    closureDays: 5, concernedCount: 1, limit: 25, offset: 0, hasMore: false,
    candidates: [previewCandidate],
  };
  assert.deepEqual(closurePreviewResponse(preview), preview);
  for (const wrong of [
    { ...preview, startsOn: "2026-02-15" }, { ...preview, endsOn: "2026-02-30" },
    { ...preview, closureDays: -1 }, { ...preview, candidates: [{ ...previewCandidate, lostDays: "5" }] },
    { ...preview, candidates: [{ ...previewCandidate, membershipId: "not-a-uuid" }] },
    { ...preview, candidates: [previewCandidate, previewCandidate], limit: 1 },
    { ...preview, siteId: "not-a-uuid" }, { ...preview, concernedCount: null },
    { ...preview, limit: 0 }, { ...preview, offset: -1 }, { ...preview, hasMore: "no" },
  ]) assert.throws(() => closurePreviewResponse(wrong));
});

test("a list, its detail and its summary keep the counts and dates of the API", () => {
  const item = {
    id: id(20), siteId: id(2), siteName: "Centre", startsOn: "2026-02-10", endsOn: "2026-02-14",
    reason: "Travaux", closureDays: 5, createdAt: "2026-02-01T10:00:00.000Z",
    activeExtensionCount: 0, undoneExtensionCount: 0,
  };
  const page = { items: [item], limit: 25, offset: 0, hasMore: false };
  assert.deepEqual(closureListResponse(page), page);
  assert.deepEqual(closureDetailResponse(detail), detail);
  assert.deepEqual(closureSummaryFromDetail(detail), item);
  assert.deepEqual(closureDatesLabel("2026-02-10", "2026-02-14"), "du 10/02/2026 au 14/02/2026");
  assert.equal(closureDatesLabel("2026-08-10", "2026-08-10"), "10/08/2026");
  assert.equal(memberCountLabel(1), "1 abonnement");
  assert.equal(memberCountLabel(2), "2 abonnements");
  assert.throws(() => closureListResponse({ ...page, items: [{ ...item, endsOn: "2026-02-09" }] }));
  assert.throws(() => closureListResponse({ ...page, items: [item, item], limit: 1 }));
  assert.throws(() => closureDetailResponse({ ...detail, candidates: [{ ...detail.candidates[0], extensionStatus: "other" }] }));
  assert.throws(() => closureDetailResponse({ ...detail, candidates: [detail.candidates[0], detail.candidates[0]], limit: 1 }));
  assert.throws(() => closureDetailResponse({ ...detail, hasMore: undefined }));
});

test("an extension and an undo return the changed periods and skipped members", () => {
  const extended = {
    closureId: id(20), extendedCount: 1, alreadyExtended: 0, skippedCount: 0,
    extended: [change], skipped: [], detail,
  };
  assert.deepEqual(closureExtendResponse(extended), extended);
  const knocked = { ...extended, skippedCount: 1, skipped: [{ membershipId: id(10), memberId: id(11), name: "Amina Idrissi", reason: "successor_site" }] };
  assert.deepEqual(closureExtendResponse(knocked), knocked);
  const undone = {
    closureId: id(20), restoredCount: 0, skippedCount: 1, restored: [],
    skipped: [{ membershipId: id(10), memberId: id(11), extensionId: id(30), reason: "changed" }],
    detail,
  };
  assert.deepEqual(closureUndoResponse(undone), undone);
  assert.throws(() => closureExtendResponse({ ...extended, extended: [{ ...change, periods: [{ ...change.periods[0], periodId: "x" }] }] }));
  assert.throws(() => closureExtendResponse({ ...extended, skipped: [{ ...knocked.skipped[0], reason: "other" }] }));
  assert.throws(() => closureUndoResponse({ ...undone, skipped: [{ ...undone.skipped[0], reason: 1 }] }));
  const movedPreview = {
    siteId: id(2), siteName: "Centre", startsOn: "2026-02-10", endsOn: "2026-02-14",
    closureDays: 5, concernedCount: 1, limit: 25, offset: 0, hasMore: false,
    candidates: [{
      ...previewCandidate, movedCount: 1, movedStartDate: "2026-03-06", movedEndDate: "2026-04-06",
    }],
  };
  assert.deepEqual(closurePreviewResponse(movedPreview), movedPreview);
  assert.throws(() => closurePreviewResponse({ ...movedPreview, candidates: [{ ...movedPreview.candidates[0], skipReason: "other" }] }));

  const many = Array.from({ length: 201 }, (_, index) => ({ ...change, membershipId: id(1000 + index) }));
  assert.equal(closureExtendResponse({ ...extended, extendedCount: 201, extended: many }).extended.length, 201);
  assert.equal(closureUndoResponse({ ...undone, restoredCount: 201, restored: many }).restored.length, 201);
  assert.equal(closureUndoResponse({
    ...undone, skippedCount: 201, restoredCount: 0, restored: [],
    skipped: Array.from({ length: 201 }, (_, index) => ({ ...undone.skipped[0], membershipId: id(1000 + index) })),
  }).skipped.length, 201);
});
