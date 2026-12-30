import test from "node:test";
import assert from "node:assert/strict";

import { canViewLedger, ledgerDateIssue, ledgerFilters, ledgerFiltersWithoutDates, ledgerHref, ledgerPage, ledgerQuery, reverseValidationError } from "./contracts.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const payment = (overrides = {}) => ({
  id: id(40),
  membershipId: id(70),
  siteId: id(2),
  collectedSiteId: id(5),
  amountMinor: "30000",
  receivedAt: "2026-11-29T10:30:00.000Z",
  recordedBy: { id: id(3), email: "staff@example.test" },
  reversal: null,
  ...overrides,
});

test("the ledger validator reads only the rendered fields of a receipt", () => {
  const parsed = ledgerPage({
    items: [payment({ reversal: { reason: "Montant corrigé", reversedAt: "2026-11-29T12:00:00.000Z" } })],
    limit: 25,
    offset: 0,
    hasMore: true,
  });
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].recordedBy.email, "staff@example.test");
  assert.equal(parsed.items[0].collectedSiteId, id(5), "the collection site selects the displayed local date");
  assert.deepEqual(parsed.items[0].reversal, { reason: "Montant corrigé", reversedAt: "2026-11-29T12:00:00.000Z" });
  assert.equal(parsed.hasMore, true);
  assert.equal(("method" in parsed.items[0]), false, "unrendered receipt fields are not echoed");
});

test("the ledger reads the correction marks and accepts an older API", () => {
  const correction = { replacesPaymentId: id(60), replacedByPaymentId: null, cashDueMinor: "0", cashReturnTracked: true };
  assert.deepEqual(ledgerPage({ items: [payment({ correction }), payment({ correction: null }), payment()], hasMore: false })
    .items.map((item) => item.correction), [correction, null, null]);
  assert.throws(() => ledgerPage({ items: [payment({ correction: { ...correction, cashDueMinor: "-5" } })], hasMore: false }));
});

test("ledger retains collector identity and accepts older API responses", () => {
  const result = ledgerPage({ items: [
    payment({ recordedBy: { id: id(3), email: null, displayName: "Nadia", role: "owner", identified: true } }),
    payment({ recordedBy: { id: id(4), email: null } }),
  ], hasMore: false });
  assert.equal(result.items[0].recordedBy.displayName, "Nadia");
  assert.equal(result.items[0].recordedBy.role, "owner");
  assert.equal(result.items[0].recordedBy.identified, true);
  assert.equal(result.items[1].recordedBy.identified, false);
});

test("ledger payments carry the member code only when the API sends one", () => {
  const read = (overrides) => ledgerPage({ items: [payment(overrides)], hasMore: false }).items[0].memberCode;
  assert.equal(read({ memberCode: "124" }), "124");
  assert.equal(read({ memberCode: null }), null, "the reader may not see the member");
  assert.equal(read({}), null, "the previous API sends no code");
  for (const memberCode of ["099", "GT-1", 124, ""]) assert.throws(() => read({ memberCode }), JSON.stringify(memberCode));
});

test("ledger distinguishes an omitted selected collector from an explicit unavailable one", () => {
  assert.equal("selectedCollector" in ledgerPage({ items: [], hasMore: false }), false);
  assert.equal(ledgerPage({ items: [], hasMore: false, selectedCollector: null }).selectedCollector, null);
  assert.deepEqual(ledgerPage({ items: [], hasMore: false, selectedCollector: { authUserId: id(3), displayName: " ", role: "owner" } }).selectedCollector, { authUserId: id(3), label: "Propriétaire" });
  for (const selectedCollector of [{}, { authUserId: "x", displayName: null, role: null }, { authUserId: id(3), displayName: 1, role: null }, { authUserId: id(3), displayName: null, role: "admin" }, "Nadia"]) {
    assert.throws(() => ledgerPage({ items: [], hasMore: false, selectedCollector }));
  }
});

test("a malformed ledger payload is rejected", () => {
  for (const broken of [
    null,
    { items: "all", hasMore: false },
    { items: [payment({ amountMinor: "12.50" })], hasMore: false },
    { items: [payment({ collectedSiteId: "not-a-uuid" })], hasMore: false },
    { items: [payment({ receivedAt: "2026-11-29 10:30" })], hasMore: false },
    { items: [payment({ recordedBy: { id: id(3) } })], hasMore: false },
    { items: [payment({ reversal: { reason: "x" } })], hasMore: false, },
    { items: [payment({ reversal: {} })], hasMore: false },
  ]) {
    assert.throws(() => ledgerPage(broken));
  }
});

test("ledger filters accept only well-formed single values", () => {
  assert.deepEqual(ledgerFilters({}), {});
  assert.deepEqual(
    ledgerFilters({ siteId: id(2), recordedByAuthUserId: id(3), receivedFrom: "2026-11-01", receivedTo: "2026-11-30" }),
    { siteId: id(2), recordedByAuthUserId: id(3), receivedFrom: "2026-11-01", receivedTo: "2026-11-30" },
  );
  assert.deepEqual(ledgerFilters({ siteId: "" }), {}, "an empty value means no filter");
  for (const broken of [
    { siteId: ["a", "b"] },
    { siteId: "not-a-uuid" },
    { recordedByAuthUserId: ["x"] },
    { recordedByAuthUserId: "00000000-0000-4000-8000" },
    { receivedFrom: "11/01/2026" },
    { receivedTo: "2026-13-40" },
  ]) {
    assert.equal(ledgerFilters(broken), null, JSON.stringify(broken));
  }
});

test("date range issues are detected without requiring both bounds", () => {
  for (const valid of [
    {},
    { receivedFrom: "2026-11-01" },
    { receivedTo: "2026-11-30" },
    { receivedFrom: "2026-11-15", receivedTo: "2026-11-15" },
    { receivedFrom: "2099-01-01" },
    { receivedFrom: "", receivedTo: "" },
  ]) {
    assert.equal(ledgerDateIssue(valid), null, JSON.stringify(valid));
  }
  assert.equal(ledgerDateIssue({ receivedFrom: "2026-11-30", receivedTo: "2026-11-01" })?.field, "receivedTo");
  assert.match(ledgerDateIssue({ receivedFrom: "2026-11-30", receivedTo: "2026-11-01" }).message, /postérieure/);
  assert.equal(ledgerDateIssue({ receivedFrom: "2026-02-31" })?.field, "receivedFrom");
  assert.equal(ledgerDateIssue({ receivedTo: "11/01/2026" })?.field, "receivedTo");
  assert.match(ledgerDateIssue({ receivedTo: "2026-13-40" }).message, /AAAA-MM-JJ/);
  assert.equal(ledgerDateIssue({ receivedFrom: ["2026-11-01", "2026-11-02"] }), null, "repeated values stay a malformed query");
  assert.deepEqual(
    ledgerFiltersWithoutDates({ siteId: id(2), recordedByAuthUserId: id(3), receivedFrom: "2026-11-30", receivedTo: "2026-11-01" }),
    { siteId: id(2), recordedByAuthUserId: id(3) },
  );
  assert.equal(ledgerFiltersWithoutDates({ siteId: "not-a-uuid", receivedFrom: "bad" }), null);
});

test("the ledger query sends the #62 payment filters verbatim", () => {
  const query = ledgerQuery(
    { siteId: id(2), recordedByAuthUserId: id(3), receivedFrom: "2026-11-01", receivedTo: "2026-11-30" },
    25,
    25,
  );
  assert.equal(query.get("siteId"), id(2));
  assert.equal(query.get("recordedByAuthUserId"), id(3));
  assert.equal(query.get("receivedFrom"), "2026-11-01");
  assert.equal(query.get("receivedTo"), "2026-11-30");
  assert.equal(query.get("offset"), "25");
  assert.equal(query.get("limit"), "25");
  assert.equal(query.get("view"), "ledger");

  const bare = ledgerQuery({}, 0, 25);
  assert.deepEqual([...bare.keys()].sort(), ["limit", "offset", "view"]);
});

test("pagination links keep the filters and the organization", () => {
  const filters = { recordedByAuthUserId: id(3), receivedFrom: "2026-11-01" };
  assert.equal(
    ledgerHref(id(1), filters, 50),
    `/dashboard/payments?recordedByAuthUserId=${id(3)}&receivedFrom=2026-11-01&offset=50&organization=${id(1)}`,
  );
  assert.equal(ledgerHref(id(1), {}), `/dashboard/payments?organization=${id(1)}`);
});

test("the reversal dialog demands a reason and, only when enabled, the PIN", () => {
  assert.equal(reverseValidationError("", null, false), "Indiquez le motif.");
  assert.equal(reverseValidationError("   ", null, false), "Indiquez le motif.");
  assert.equal(reverseValidationError("x".repeat(501), null, false), "Le motif est limité à 500 caractères.");
  assert.equal(reverseValidationError("Erreur de montage", null, false), null, "no PIN demanded while the policy is off");
  assert.equal(reverseValidationError("Erreur de montage", null, true), "Saisissez votre code de caisse à 4 chiffres.");
  assert.equal(reverseValidationError("Erreur de montage", "12345", true), "Saisissez votre code de caisse à 4 chiffres.");
  assert.equal(reverseValidationError("Erreur de montage", "5614", true), null);
  assert.equal(reverseValidationError("Erreur de montage", "abcd", true), "Saisissez votre code de caisse à 4 chiffres.");
});

test("the ledger read stays owner-only in presentation", () => {
  const organization = (overrides = {}) => ({
    id: id(1), name: "Gym", role: "owner", status: "active",
    sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
    cashPinRequired: false, hasCashPin: true, ...overrides,
  });
  assert.equal(canViewLedger(organization()), true);
  assert.equal(canViewLedger(organization({ status: "suspended" })), true, "a suspended owner keeps read access");
  assert.equal(canViewLedger(organization({ role: "manager" })), false);
  assert.equal(canViewLedger({
    ...organization(),
    role: "custom",
    customRole: { id: id(9), name: "Front desk", permissions: ["payments.read", "payments.collect", "payments.summary.read", "periods.read"] },
  }), false, "the ledger screen is an Owner surface; custom receipts access keeps its own screens");
});

test("ledger links keep filters and use a single database anchor instead of a deep offset", () => {
  const filters = { siteId: id(1), afterId: id(2), reversal: "reversed" };
  const url = new URL(ledgerHref(id(3), filters, 25000), "https://example.test");
  assert.deepEqual(ledgerFilters(Object.fromEntries(url.searchParams)), filters);
  const applied = { siteId: id(1), reversal: "reversed" };
  const previous = { ...applied, beforeId: id(4) };
  assert.equal(ledgerHref(id(3), previous, 0), ledgerHref(id(3), applied), "page one must include newly recorded payments");
  assert.equal(ledgerHref(id(3), filters, 0), ledgerHref(id(3), applied));
  const pageTwo = new URL(ledgerHref(id(3), previous, 25), "https://example.test");
  assert.deepEqual(ledgerFilters(Object.fromEntries(pageTwo.searchParams)), previous);
  const query = ledgerQuery(filters, 25000, 25);
  assert.equal(query.get("offset"), "0");
  assert.equal(query.get("afterId"), id(2));
  assert.equal(query.get("reversal"), "reversed");
  assert.equal(ledgerFilters({ ...filters, beforeId: id(3) }), null);
  assert.equal(ledgerFilters({ reversal: "invalid" }), null);
  assert.equal(ledgerFilters({ beforeId: "invalid" }), null);
});
