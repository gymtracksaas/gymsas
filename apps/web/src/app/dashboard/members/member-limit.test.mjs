import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyMemberUsage,
  memberUsageHint,
  validateArchiveMembersBatch,
  validateMemberLimitAlert,
  validateMemberLimitCandidates,
} from "./member-limit.ts";

test("validateMemberLimitCandidates parses valid owner response and rejects malformed payloads", () => {
  const valid = validateMemberLimitCandidates({
    planName: "Pro Mensuel",
    memberLimit: 300,
    membersUsed: 300,
    candidates: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        siteId: "22222222-2222-4222-8222-222222222222",
        siteName: "Centre-ville",
        memberCode: 104,
        firstName: "Karim",
        lastName: "Bennani",
        lastPaymentDate: "2026-10-15",
        dueAmountMinor: "30000",
        hasRunningMembership: false,
      },
    ],
  });
  assert.equal(valid.membersUsed, 300);
  assert.equal(valid.candidates.length, 1);
  assert.equal(valid.candidates[0]?.lastPaymentDate, "2026-10-15");

  assert.throws(() => validateMemberLimitCandidates(null));
  assert.throws(() => validateMemberLimitCandidates({ membersUsed: -1, memberLimit: 300, candidates: [] }));
});

test("validateArchiveMembersBatch parses counts cleanly", () => {
  assert.deepEqual(
    validateArchiveMembersBatch({ archivedCount: 5, membersUsed: 295, memberLimit: 300 }),
    { archivedCount: 5, membersUsed: 295, memberLimit: 300 },
  );
  assert.throws(() => validateArchiveMembersBatch({ archivedCount: -1, membersUsed: 0, memberLimit: 300 }));
});

test("validateMemberLimitAlert accepts only notified or already_notified", () => {
  assert.deepEqual(validateMemberLimitAlert({ status: "notified" }), { status: "notified" });
  assert.deepEqual(validateMemberLimitAlert({ status: "already_notified" }), { status: "already_notified" });
  assert.throws(() => validateMemberLimitAlert({ status: "other" }));
});

test("classifyMemberUsage and memberUsageHint distinguish normal, 80%, 90%, 100%, and over-limit", () => {
  assert.equal(classifyMemberUsage(239, 300).severity, "normal");
  assert.equal(classifyMemberUsage(240, 300).severity, "warning");
  assert.equal(classifyMemberUsage(270, 300).severity, "high");
  assert.equal(classifyMemberUsage(300, 300).severity, "reached");
  assert.equal(classifyMemberUsage(250, 200).severity, "exceeded");
  assert.match(memberUsageHint(250, 200), /Limite dépassée/);
  assert.match(memberUsageHint(300, 300), /Limite atteinte/);
  assert.match(memberUsageHint(270, 300), /90 %/);
  assert.match(memberUsageHint(240, 300), /80 %/);
});
