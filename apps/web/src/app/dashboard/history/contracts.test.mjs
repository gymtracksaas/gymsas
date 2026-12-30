import assert from "node:assert/strict";
import test from "node:test";

import { HISTORY_CATEGORY_LABELS, historyHref, historyPageValidator, historyQuery, readHistoryFilters } from "./contracts.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const entry = (overrides = {}) => ({
  id: id(1), action: "member.updated", category: "member", createdAt: "2026-12-28T10:00:00.000Z", siteId: id(2),
  actor: { authUserId: id(10), name: "Karim Alaoui" },
  member: { id: id(3), code: "124", name: "Amina B", available: true },
  target: { type: "member", id: id(3), name: null },
  membershipId: null, amountMinor: null, reason: null,
  changes: [{ field: "phone", from: "+212600000001", to: "+212600000002" }],
  erasedFields: [], permissions: null, sites: null, duplicateCodes: [], membershipTerms: null, messageText: null, importSummary: null, importResult: null, ...overrides,
});
const page = (items, overrides = {}) => ({ items, hasNewer: false, hasOlder: true, ...overrides });

test("a valid page keeps every field and drops what it does not know", () => {
  const full = entry({
    permissions: { added: ["members.read"], removed: [] }, sites: { addedIds: [id(2)], removedIds: [id(4)] },
    amountMinor: "20000", membershipId: id(5), reason: "Erreur", duplicateCodes: ["124", "126"],
    messageText: { message: "ending", language: "darija" },
    membershipTerms: { planName: "Mensuel", priceMinor: "20000", startDate: "2026-12-01", endDate: "2026-12-31" },
    importResult: { imported: 185, refused: 7, skipped: 3, waiting: 0 },
  });
  assert.deepEqual(historyPageValidator()(page([{ ...full, future: "value" }])), page([full]));
  const empty = entry({ actor: null, member: null, siteId: null, changes: [] });
  assert.deepEqual(historyPageValidator()(page([empty])).items, [empty]);
  const { duplicateCodes, membershipTerms, messageText, importSummary, importResult, ...previous } = entry();
  assert.deepEqual(historyPageValidator()(page([previous])).items, [{ ...previous, duplicateCodes, membershipTerms, messageText, importSummary, importResult }], "an API without these fields stays valid");
});

test("an action, a type or a changed field added later does not refuse the page", () => {
  const later = entry({ action: "import.finished", category: "import", target: { type: "import", id: id(7), name: null }, changes: [{ field: "locker", from: null, to: "12" }] });
  assert.deepEqual(historyPageValidator()(page([later])).items, [later]);
});

test("a malformed page is refused", () => {
  const validate = historyPageValidator();
  for (const value of [null, [], {}, page(null), { items: [], hasNewer: false }, page([], { hasNewer: "false" }), page(Array.from({ length: 26 }, () => entry()))]) {
    assert.throws(() => validate(value), undefined, JSON.stringify(value)?.slice(0, 80));
  }
  for (const overrides of [
    { id: "1" }, { action: null }, { category: null }, { createdAt: "2026-12-28" }, { createdAt: "2026-12-28T10:00:00+01:00" },
    { siteId: "centre" }, { siteId: undefined }, { actor: { authUserId: "x", name: null } }, { actor: { authUserId: id(10) } },
    { member: { id: "x", code: null, name: null, available: true } }, { member: { id: id(3), code: "012", name: null, available: true } },
    { member: { id: id(3), name: null, available: true } }, { member: { id: id(3), code: null, name: null } },
    { target: null }, { target: { type: null, id: id(3), name: null } }, { target: { type: "member", id: "x", name: null } },
    { membershipId: "x" }, { amountMinor: 20000 }, { amountMinor: "-1" }, { reason: 1 },
    { changes: null }, { changes: [{ field: "phone", from: 1, to: null }] }, { changes: [{ field: "phone", to: null }] },
    { erasedFields: [1] }, { permissions: { added: [] } }, { sites: { addedIds: ["x"], removedIds: [] } },
    { membershipTerms: "Mensuel" }, { membershipTerms: { planName: "Mensuel", priceMinor: 20000, startDate: "2026-12-01", endDate: "2026-12-31" } },
    { membershipTerms: { planName: "", priceMinor: "20000", startDate: "2026-12-01", endDate: "2026-12-31" } },
    { messageText: "ending" }, { messageText: { message: "ending" } }, { messageText: { message: 1, language: "fr" } },
    { duplicateCodes: "124" }, { duplicateCodes: [124] }, { duplicateCodes: ["Amina"] }, { duplicateCodes: ["124", "125", "126", "127", "128", "129"] },
    { importSummary: "200" }, { importSummary: { totalRows: 200 } },
    { importSummary: { totalRows: 200, readyRows: 185, duplicateRows: 8, errorRows: 4, skippedRows: 3, correctedRows: "2" } },
    { importSummary: { totalRows: 200, readyRows: 185, duplicateRows: 8, errorRows: 4, skippedRows: -1, correctedRows: 2 } },
    { importSummary: { totalRows: 200, readyRows: 185, duplicateRows: 8, errorRows: 4, skippedRows: 1.5, correctedRows: 2 } },
    { importResult: "185" }, { importResult: { imported: 185 } },
    { importResult: { imported: 185, refused: 7, skipped: 3, waiting: "0" } },
    { importResult: { imported: 185, refused: 7, skipped: -1, waiting: 0 } },
    { importResult: { imported: 185, refused: 7, skipped: 3, waiting: 1.5 } },
    { importResult: { imported: 100_001, refused: 0, skipped: 0, waiting: 0 } },
  ]) assert.throws(() => validate(page([entry(overrides)])), undefined, JSON.stringify(overrides));
});

test("an undone import keeps only its removed and kept counts", () => {
  const importUndo = { removed: 190, kept: 10 };
  const undone = entry({ action: "member_import.undone", importUndo });
  const parsed = historyPageValidator()(page([undone]));
  assert.deepEqual(parsed.items, [undone]);
  const { importUndo: _omitted, ...withoutUndo } = entry({ action: "member_import.undone" });
  assert.deepEqual(historyPageValidator()(page([entry({ action: "member_import.undone", importUndo: null })])).items, [withoutUndo]);
  for (const overrides of [
    { importUndo: "190" }, { importUndo: { removed: 190 } },
    { importUndo: { removed: "190", kept: 10 } }, { importUndo: { removed: -1, kept: 10 } },
    { importUndo: { removed: 190, kept: 1.5 } }, { importUndo: { removed: 190, kept: 100_001 } },
  ]) assert.throws(() => historyPageValidator()(page([entry(overrides)])), undefined, JSON.stringify(overrides));
});

test("a bulk coverage action keeps only its plan, end date and count", () => {
  const coverageBatch = { planName: "Mensuel", endDate: "2027-04-30", count: 37 };
  const assigned = entry({ action: "membership.coverage_assigned", coverageBatch });
  assert.deepEqual(historyPageValidator()(page([assigned])).items, [assigned]);
  const { coverageBatch: _omitted, ...withoutBatch } = entry({ action: "membership.coverage_assigned" });
  assert.deepEqual(historyPageValidator()(page([entry({ action: "membership.coverage_assigned", coverageBatch: null })])).items, [withoutBatch]);
  for (const overrides of [
    { coverageBatch: "Mensuel" }, { coverageBatch: { planName: "Mensuel", endDate: "2027-04-30" } },
    { coverageBatch: { planName: "", endDate: "2027-04-30", count: 37 } },
    { coverageBatch: { planName: "Mensuel", endDate: "2027-02-30", count: 37 } },
    { coverageBatch: { planName: "Mensuel", endDate: "2027-04-30", count: 0 } },
    { coverageBatch: { planName: "Mensuel", endDate: "2027-04-30", count: 501 } },
    { coverageBatch: { planName: "Mensuel", endDate: "2027-04-30", count: "37" } },
    { coverageBatch: { planName: "Mensuel", endDate: "2027-04-30", count: 1.5 } },
  ]) assert.throws(() => historyPageValidator()(page([entry(overrides)])), undefined, JSON.stringify(overrides));
});

test("the selected person must be present and must be the requested one", () => {
  const validate = historyPageValidator(id(10));
  const selectedActor = { authUserId: id(10), name: "Karim Alaoui" };
  assert.deepEqual(validate(page([], { selectedActor })).selectedActor, selectedActor);
  assert.equal(validate(page([], { selectedActor: null })).selectedActor, null);
  assert.throws(() => validate(page([])));
  assert.throws(() => validate(page([], { selectedActor: { authUserId: id(11), name: null } })));
});

test("filters become one API query and one shareable address", () => {
  const params = { organization: id(9), siteId: id(2), actorAuthUserId: id(10), category: "payment", from: "2026-12-01", to: "2026-12-28", member: " 124 ", afterId: id(1) };
  const { filters, issue } = readHistoryFilters(params);
  assert.equal(issue, null);
  const { organization, ...expected } = { ...params, member: "124" };
  assert.deepEqual(filters, expected);
  assert.deepEqual(Object.fromEntries(historyQuery(filters)), { limit: "25", ...expected });
  const url = new URL(historyHref(organization, filters), "https://example.test");
  assert.equal(url.pathname, "/dashboard/history");
  assert.deepEqual(Object.fromEntries(url.searchParams), { ...expected, organization });
  assert.equal(historyHref(organization), `/dashboard/history?organization=${organization}`);
  assert.deepEqual(readHistoryFilters({ siteId: "", category: "", member: "  " }), { filters: {}, issue: null });
  assert.equal(Object.keys(HISTORY_CATEGORY_LABELS).length, 8);
});

test("one cursor is accepted and two are refused", () => {
  assert.equal(historyQuery(readHistoryFilters({ afterId: id(1) }).filters).get("afterId"), id(1));
  assert.equal(historyQuery(readHistoryFilters({ beforeId: id(1) }).filters).get("beforeId"), id(1));
  for (const params of [
    { afterId: id(1), beforeId: id(2) }, { afterId: "x" }, { beforeId: "x" }, { siteId: "x" }, { actorAuthUserId: "x" },
    { category: "credential" }, { category: "toString" }, { member: ["124", "125"] }, { from: ["2026-12-01"] },
  ]) assert.equal(readHistoryFilters(params), null, JSON.stringify(params));
});

test("a member is found by the short code or the old number only", () => {
  for (const [typed, sent] of [["124", "124"], ["999999999", "999999999"], ["GT-000255", "GT-000255"], ["gt-000255", "GT-000255"], ["GT-1000000", "GT-1000000"]]) {
    assert.deepEqual(readHistoryFilters({ member: typed }), { filters: { member: sent }, issue: null }, typed);
  }
  for (const typed of ["12", "0124", "1000000000", "Amina", "0612345678", "GT-255", "GT-000000", "GT-0000255", "GT-9223372036854775808", "124%"]) {
    const { filters, issue } = readHistoryFilters({ member: typed });
    assert.equal(issue?.field, "member", typed);
    assert.match(issue.message, /124.*GT-000255/);
    assert.equal(filters.member, undefined);
  }
});

test("dates are checked before any request", () => {
  assert.equal(readHistoryFilters({ from: "2026-02-31" }).issue.field, "from");
  assert.equal(readHistoryFilters({ to: "hier" }).issue.field, "to");
  assert.match(readHistoryFilters({ from: "2026-12-02", to: "2026-12-01" }).issue.message, /« Au ».*« Du »/);
  assert.equal(readHistoryFilters({ from: "2026-12-01", to: "2026-12-01" }).issue, null);
});
