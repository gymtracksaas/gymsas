import test from "node:test";
import assert from "node:assert/strict";

import { MEMBER_SEARCH_LIMIT, parseMemberSearchOutcome } from "./member-search-contract.ts";
import { narrowMemberSearchInput } from "./member-search-input.ts";
import { memberSearchPageValidator } from "./member-search-validation.ts";

const ORGANIZATION = "00000000-0000-4000-8000-000000000011";
const SITE = "00000000-0000-4000-8000-000000000021";
const OTHER_SITE = "00000000-0000-4000-8000-000000000022";

function member(overrides = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000090",
    organizationId: ORGANIZATION,
    siteId: SITE,
    memberCode: "190",
    memberNumber: "GT-000090",
    fullName: "Test Member",
    firstName: "Test",
    lastName: "Member",
    phone: null,
    email: null,
    status: "active",
    photoVersion: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    membershipSummary: null,
    ...overrides,
  };
}

function page(items = [member()], overrides = {}) {
  return { items, limit: MEMBER_SEARCH_LIMIT, offset: 0, hasMore: false, ...overrides };
}

test("narrows only a complete, valid member-search input", () => {
  assert.deepEqual(
    narrowMemberSearchInput({ organizationId: ORGANIZATION, siteId: SITE, query: "  Amine ", offset: 0 }),
    { organizationId: ORGANIZATION, siteId: SITE, query: "Amine", offset: 0 },
  );
  for (const input of [
    null,
    undefined,
    "search",
    [],
    {},
    { organizationId: "bad", siteId: SITE, query: "", offset: 0 },
    { organizationId: ORGANIZATION, siteId: "bad", query: "", offset: 0 },
    { organizationId: ORGANIZATION, siteId: SITE, query: "x".repeat(101), offset: 0 },
    { organizationId: ORGANIZATION, siteId: SITE, query: "", offset: -1 },
    { organizationId: ORGANIZATION, siteId: SITE, query: "", offset: 1.5 },
    { organizationId: ORGANIZATION, siteId: SITE, query: "", offset: 100_001 },
    { organizationId: ORGANIZATION, siteId: SITE, query: 5, offset: 0 },
  ]) {
    assert.equal(narrowMemberSearchInput(input), null, JSON.stringify(input));
  }
});

test("accepts only active members at the requested site and organization", () => {
  const validate = memberSearchPageValidator(ORGANIZATION, SITE, MEMBER_SEARCH_LIMIT, 0);
  assert.deepEqual(validate(page()), page());
  assert.throws(() => validate(page([member({ siteId: OTHER_SITE })])), /scope/i);
  assert.throws(() => validate(page([member({ status: "inactive" })])), /scope/i);
  assert.throws(() => validate(page([member({ organizationId: OTHER_SITE })])), /member|organization/i);
  assert.throws(() => validate(page([], { limit: 5 })), /page|bounds|limit|offset/i);
  assert.throws(() => validate(page([], { offset: 10 })), /page|bounds|limit|offset/i);
  assert.throws(() => validate(page(Array.from({ length: 11 }, () => member()))), /page|bounds|limit/i);
});

test("parses only valid member-search outcomes", () => {
  const validItem = { value: "id-1", label: "Test Member", detail: "Site A · #id-1" };
  assert.deepEqual(parseMemberSearchOutcome({ ok: true, items: [validItem], hasMore: false }), {
    ok: true,
    items: [validItem],
    hasMore: false,
  });
  assert.deepEqual(parseMemberSearchOutcome({ ok: false, message: "Unavailable" }), {
    ok: false,
    message: "Unavailable",
  });
  for (const invalid of [
    null,
    undefined,
    [],
    "ok",
    {},
    { ok: true, items: "bad", hasMore: false },
    { ok: true, items: [], hasMore: "no" },
    { ok: true, items: Array.from({ length: MEMBER_SEARCH_LIMIT + 1 }, () => validItem), hasMore: true },
    { ok: true, items: [{ value: "", label: "Test", detail: "Site" }], hasMore: false },
    { ok: true, items: [{ value: "id-1", label: 42, detail: "Site" }], hasMore: false },
    { ok: false, message: "" },
    { ok: false, message: 123 },
  ]) {
    assert.equal(parseMemberSearchOutcome(invalid), null, JSON.stringify(invalid));
  }
});
