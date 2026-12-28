import test from "node:test";
import assert from "node:assert/strict";

import {
  canRemind,
  MEMBER_SEARCH_LIMIT,
  matchReasonLabel,
  parseMatchReason,
  parseMemberSearchAnswer,
  searchReminderFacts,
} from "./member-search-result.ts";

const MEMBERSHIP = "00000000-0000-4000-8000-000000000004";
const OLDER_MEMBERSHIP = "00000000-0000-4000-8000-000000000006";
const PERIOD = "00000000-0000-4000-8000-000000000005";

function summary(overrides = {}) {
  return {
    membershipId: MEMBERSHIP,
    membershipStatus: "active",
    membershipStartDate: "2026-12-01",
    membershipEndDate: "2027-01-01",
    membershipEnded: false,
    payment: "paid",
    dueMembershipId: null,
    duePeriodId: null,
    dueAmountMinor: null,
    ...overrides,
  };
}

function item(overrides = {}) {
  return {
    member: {
      id: "00000000-0000-4000-8000-000000000003",
      siteId: "00000000-0000-4000-8000-000000000002",
      firstName: "Salma",
      lastName: "Alami",
      memberCode: "1234",
      memberNumber: null,
      phone: null,
      status: "active",
    },
    siteName: "Centre",
    matchReason: "code",
    canMessage: false,
    canEditPhone: false,
    canAddMembership: false,
    ...overrides,
  };
}

function answer(overrides = {}) {
  return { ok: true, items: [item()], hasMore: false, newMemberForm: null, ...overrides };
}

test("each result says in French why it was found", () => {
  assert.deepEqual(["code", "phone", "name"].map(matchReasonLabel), ["Code", "Téléphone", "Nom"]);
  assert.throws(() => parseMatchReason("email"));
});

test("a reminder needs a started membership that is not suspended", () => {
  const today = "2026-12-28";
  assert.equal(canRemind(summary(), today), true);
  assert.equal(canRemind(summary({ membershipStartDate: today }), today), true);
  assert.equal(canRemind(summary({ membershipStatus: "expired", membershipEnded: true }), today), true);
  for (const refused of [undefined, null, summary({ membershipStartDate: "2026-12-29" }), summary({ membershipStatus: "suspended" })]) {
    assert.equal(canRemind(refused, today), false);
  }
  assert.equal(canRemind(summary(), ""), false);
});

test("a reminder names the amount only when the membership it speaks about is the unpaid one", () => {
  const due = { payment: "unpaid", dueMembershipId: MEMBERSHIP, duePeriodId: PERIOD, dueAmountMinor: "20000" };
  assert.deepEqual(searchReminderFacts(summary(due)), {
    purpose: "reminder",
    periodId: null,
    dateKind: "membership-end",
    status: "current",
    ended: false,
    endDate: "2027-01-01",
    dueDate: null,
    amountMinor: "20000",
  });
  assert.equal(searchReminderFacts(summary({ ...due, dueMembershipId: OLDER_MEMBERSHIP })).amountMinor, null);
  assert.equal(searchReminderFacts(summary()).amountMinor, null);
  assert.equal(searchReminderFacts(summary({ membershipEnded: true })).ended, true);
  assert.equal(searchReminderFacts(summary({ membershipStatus: "expired" })).ended, true);
});

test("the browser keeps an absent summary apart from a member without membership", () => {
  const parsed = parseMemberSearchAnswer(answer({
    items: [item(), item({ membershipSummary: null }), item({ membershipSummary: summary() })],
    hasMore: true,
    newMemberForm: "register",
  }));
  assert.equal(parsed.ok, true);
  assert.equal(Object.hasOwn(parsed.items[0], "membershipSummary"), false);
  assert.equal(parsed.items[1].membershipSummary, null);
  assert.equal(parsed.items[2].membershipSummary.membershipId, MEMBERSHIP);
  assert.deepEqual(parseMemberSearchAnswer({ ok: false, message: "Indisponible" }), { ok: false, message: "Indisponible" });
});

test("the browser refuses a malformed search answer", () => {
  for (const invalid of [
    null,
    [],
    {},
    { ok: false, message: "" },
    answer({ items: "bad" }),
    answer({ items: Array.from({ length: MEMBER_SEARCH_LIMIT + 1 }, () => item()) }),
    answer({ hasMore: "no" }),
    answer({ newMemberForm: "other" }),
    answer({ items: [item({ matchReason: "email" })] }),
    answer({ items: [item({ canMessage: undefined })] }),
    answer({ items: [item({ siteName: null })] }),
    answer({ items: [item({ member: { ...item().member, status: "deleted" } })] }),
    answer({ items: [item({ membershipSummary: summary({ payment: "unpaid" }) })] }),
  ]) {
    assert.throws(() => parseMemberSearchAnswer(invalid), JSON.stringify(invalid));
  }
});
