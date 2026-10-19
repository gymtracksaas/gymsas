import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canDisplayMembershipSite, canManageMembershipSite, membershipMutationMatches, membershipPlanOptions, membershipRelationsMatch, validateMembership, validateMembershipPage, validatePlan, validMembershipDate } from "./contracts.ts";
import { membershipFilters, workspaceHref } from "./navigation.ts";

const createAction = readFileSync(new URL("./actions.ts", import.meta.url), "utf8");
const form = readFileSync(new URL("./_components/membership-form.tsx", import.meta.url), "utf8");

const ORG = "00000000-0000-4000-8000-000000000001";
const membership = {
  id: "00000000-0000-4000-8000-000000000002", organizationId: ORG,
  siteId: "00000000-0000-4000-8000-000000000003", memberId: "00000000-0000-4000-8000-000000000004",
  planId: "00000000-0000-4000-8000-000000000005", startDate: "2026-10-31", endDate: "2027-01-31",
  status: "active", createdAt: "2026-10-12T12:00:00.000Z", updatedAt: "2026-10-12T12:00:00.000Z",
};

test("membership validator preserves date-only values and strips uncontracted fields", () => {
  assert.deepEqual(validateMembership({ ...membership, internal: "ignored" }), membership);
  assert.deepEqual(validateMembershipPage({ items: [membership], limit: 25, offset: 50, hasMore: true }, { limit: 25, offset: 50 }), {
    items: [membership], limit: 25, offset: 50, hasMore: true,
  });
});

test("membership validators reject mismatched pagination, oversized pages, bad states, and invalid dates", () => {
  assert.throws(() => validateMembershipPage({ items: [], limit: 25, offset: 0, hasMore: false }, { limit: 25, offset: 25 }));
  assert.throws(() => validateMembershipPage({ items: Array(2).fill(membership), limit: 1, offset: 0, hasMore: true }, { limit: 1, offset: 0 }));
  for (const invalid of [
    { ...membership, status: "pending" }, { ...membership, startDate: "2026-02-29" },
    { ...membership, endDate: "2026-01-01" }, { ...membership, siteId: "foreign" },
  ]) assert.throws(() => validateMembership(invalid));
  assert.equal(validMembershipDate("2024-02-29"), true);
  assert.equal(validMembershipDate("2025-02-29"), false);
  assert.equal(validMembershipDate("2025-1-09"), false);
});

test("plan validator preserves decimal strings without numeric conversion", () => {
  const plan = { id: "00000000-0000-4000-8000-000000000006", organizationId: ORG, name: "Annual", price: "300.00", currency: "MAD", durationMonths: 12, isActive: true };
  assert.deepEqual(validatePlan({ ...plan, internal: true }), plan);
  assert.throws(() => validatePlan({ ...plan, price: 300 }));
});

test("membership plan choices allow active plans and only the current inactive plan", () => {
  const activePlan = { id: "00000000-0000-4000-8000-000000000006", organizationId: ORG, name: "Monthly", price: "30.00", currency: "MAD", durationMonths: 1, isActive: true };
  const currentInactivePlan = { ...activePlan, id: "00000000-0000-4000-8000-000000000007", isActive: false };
  const unrelatedInactivePlan = { ...activePlan, id: "00000000-0000-4000-8000-000000000008", isActive: false };
  assert.deepEqual(membershipPlanOptions([activePlan, currentInactivePlan, unrelatedInactivePlan], currentInactivePlan.id), [activePlan, currentInactivePlan]);
});

test("membership detail and edit pages reject a response for a different route id", () => {
  const detail = readFileSync(new URL("./[membershipId]/page.tsx", import.meta.url), "utf8");
  const edit = readFileSync(new URL("./[membershipId]/edit/page.tsx", import.meta.url), "utf8");
  assert.match(detail, /data\.id\.toLowerCase\(\) !== membershipId\.toLowerCase\(\)/);
  assert.match(edit, /data\.id\.toLowerCase\(\) !== membershipId\.toLowerCase\(\)/);
  assert.match(edit, /isActive: "true"/);
});

test("membership list supports the API member filter, preserves it on pagination, and rejects invalid IDs", () => {
  const filters = membershipFilters({ memberId: membership.memberId.toUpperCase(), status: "active", offset: "25" });
  assert.equal(filters.memberId, membership.memberId);
  const next = new URL(workspaceHref("/dashboard/memberships", ORG, { ...filters, offset: 50 }), "https://test.invalid");
  assert.equal(next.searchParams.get("memberId"), membership.memberId);
  assert.equal(next.searchParams.get("offset"), "50");
  assert.equal(next.searchParams.get("organization"), ORG);
  assert.throws(() => membershipFilters({ memberId: "foreign" }));
  assert.throws(() => membershipFilters({ memberId: [membership.memberId] }));
});

test("non-active provisioning and suspended organizations receive accurate read-only wording", () => {
  const list = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const create = readFileSync(new URL("./new/page.tsx", import.meta.url), "utf8");
  assert.match(list, /Membership changes are unavailable while this organization is in the \{organization\.status\} state/);
  assert.match(create, /This organization is read-only while it is in the \{organization\.status\} state/);
});

test("historical suspended Manager memberships remain visible while active scope stays site-bound", () => {
  const manager = { role: "manager", status: "suspended", sites: [] };
  assert.equal(canDisplayMembershipSite(manager, membership.siteId), true);
  assert.equal(canDisplayMembershipSite({ ...manager, status: "active" }, membership.siteId), false);
});

test("custom-role read-only context is enforced on the membership create and edit surfaces", () => {
  // The list/detail links are gated by canManageMembershipSite (asserted above);
  // these pages are reachable by direct URL, so they must refuse too.
  const create = readFileSync(new URL("./new/page.tsx", import.meta.url), "utf8");
  const edit = readFileSync(new URL("./[membershipId]/edit/page.tsx", import.meta.url), "utf8");
  const detail = readFileSync(new URL("./[membershipId]/page.tsx", import.meta.url), "utf8");
  assert.match(create, /contextOrganization\?\.role === "custom"[\s\S]*does not include membership creation/);
  assert.match(edit, /!canManageMembershipSite\(membershipResult\.organization/);
  assert.match(detail, /canManageMembershipSite\(membershipResult\.organization/);
});

test("a custom role is not offered membership write affordances", () => {
  // Membership writes are API-enforced for legacy Owner/Manager only; a custom
  // role's write routes declare no action permission yet (GYM-92), so the UI
  // must not offer create/edit even at an assigned site.
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [{ id: membership.siteId, name: "S", timezone: "Africa/Casablanca" }] };
  assert.equal(canManageMembershipSite(owner, membership.siteId), true);
  assert.equal(canManageMembershipSite({ ...owner, role: "manager" }, membership.siteId), true);
  assert.equal(canManageMembershipSite({ ...owner, role: "custom" }, membership.siteId), false);
  // Inactive-organization restrictions still apply unchanged.
  assert.equal(canManageMembershipSite({ ...owner, role: "custom", status: "suspended" }, membership.siteId), false);
  assert.equal(canManageMembershipSite({ ...owner, status: "suspended" }, membership.siteId), false);
  assert.equal(canManageMembershipSite(owner, "00000000-0000-4000-8000-000000000009"), false);
});

test("membership detail rejects unrelated Member or Plan responses", () => {
  const member = { id: membership.memberId, organizationId: ORG, siteId: membership.siteId, firstName: "A", lastName: "B", status: "active" };
  const plan = { id: membership.planId, organizationId: ORG, name: "Monthly", price: "30.00", currency: "MAD", durationMonths: 1, isActive: true };
  assert.equal(membershipRelationsMatch(membership, member, plan, ORG), true);
  assert.equal(membershipRelationsMatch(membership, { ...member, id: "00000000-0000-4000-8000-000000000006" }, plan, ORG), false);
  assert.equal(membershipRelationsMatch(membership, member, { ...plan, id: "00000000-0000-4000-8000-000000000007" }, ORG), false);
});

test("mutation response must match the requested membership identity and fields", () => {
  const expected = {
    organizationId: ORG, siteId: membership.siteId, memberId: membership.memberId, planId: membership.planId,
    startDate: membership.startDate, endDate: membership.endDate, status: membership.status,
  };
  assert.equal(membershipMutationMatches(membership, expected), true);
  assert.equal(membershipMutationMatches({ ...membership, organizationId: membership.siteId }, expected), false);
  assert.equal(membershipMutationMatches(membership, { ...expected, siteId: membership.organizationId }), false);
  assert.equal(membershipMutationMatches(membership, { ...expected, planId: membership.organizationId }), false);
  assert.equal(membershipMutationMatches(membership, { ...expected, id: membership.siteId }), false);
});

test("an unknown create outcome blocks a second submission until the list is checked", () => {
  assert.match(createAction, /if \(state\.outcomeUnknown\) return state/);
  assert.match(createAction, /result\.failure === "uncertain-mutation" \? \{ outcomeUnknown: true \}/);
  assert.match(createAction, /membershipMutationMatches\(result\.data/);
  assert.match(createAction, /membershipMutationMatches/);
  assert.match(form, /disabled=\{Boolean\(state\.outcomeUnknown\)\}/);
  assert.match(form, /Check the membership record/);
});
