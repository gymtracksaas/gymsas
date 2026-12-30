import test from "node:test";
import assert from "node:assert/strict";
import { membershipRelationsPageValidator, validateMembershipRelations } from "./relations.ts";
import { memberChoiceLabel, membershipFilters, pageOffset } from "./navigation.ts";
import { loadPrefilledCreation } from "./prefilled-creation.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const organizationId = id(1);
const member = { id: id(3), organizationId, siteId: id(2), firstName: "Sam", lastName: "Test", phone: "+212600000001", email: null, status: "active", createdAt: "2026-10-16T00:00:00Z", updatedAt: "2026-10-16T00:00:00Z", membershipSummary: null };
const plan = { id: id(4), organizationId, name: "Monthly", price: "300.00", currency: "MAD", durationMonths: 1, isActive: true };
const membership = { id: id(5), organizationId, siteId: id(2), memberId: member.id, planId: plan.id, startDate: "2026-10-16", endDate: "2026-11-15", status: "active", createdAt: member.createdAt, updatedAt: member.updatedAt, member: { id: member.id, fullName: "Sam Test", firstName: member.firstName, lastName: member.lastName }, plan: { id: plan.id, name: plan.name } };
membership.validity = { status: "active", localDate: "2026-10-16", timezone: "UTC", evaluatedAt: "2026-10-16T12:00:00.000Z" };
const organization = { id: organizationId, role: "owner", status: "active", sites: [{ id: id(2), name: "Centre" }] };

test("expanded membership validates names, relation identities, and nullable unreadable relations", () => {
  assert.deepEqual(validateMembershipRelations(membership), membership);
  assert.equal(validateMembershipRelations({ ...membership, member: null }).member, null);
  assert.equal(validateMembershipRelations({ ...membership, plan: null }).plan, null);
  for (const invalid of [undefined, {}, { id: id(99), name: "Wrong" }, { id: plan.id, name: 42 }]) {
    assert.throws(() => validateMembershipRelations({ ...membership, plan: invalid }));
  }
  assert.throws(() => validateMembershipRelations({ ...membership, member: { ...membership.member, id: id(99) } }));
  assert.deepEqual(validateMembershipRelations({ ...membership, member: { ...membership.member, email: "private" } }).member, membership.member);
});

test("history rejects another member, organization, site or status and preserves bounded pagination", () => {
  const validate = membershipRelationsPageValidator(organizationId, { limit: 25, offset: 0, memberId: member.id, siteId: member.siteId, status: "active" });
  const page = { items: [membership], limit: 25, offset: 0, hasMore: false };
  assert.equal(validate(page).items[0].startDate, "2026-10-16");
  for (const changes of [{ organizationId: id(99) }, { memberId: id(99), member: null }, { siteId: id(99) }, { status: "cancelled" }]) {
    assert.throws(() => validate({ ...page, items: [{ ...membership, ...changes }] }));
  }
  assert.throws(() => validate({ ...page, offset: 25 }));
  assert.throws(() => validate({ ...page, items: Array(26).fill(membership) }));
});

test("homonyms are distinguished by their authorized site and phone", () => {
  assert.equal(memberChoiceLabel(member, organization.sites), "Sam Test · Centre · +212600000001");
  assert.notEqual(memberChoiceLabel(member, organization.sites), memberChoiceLabel({ ...member, phone: "+212600000002" }, organization.sites));
  assert.equal(memberChoiceLabel({ ...member, phone: null }, []), "Sam Test");
});

test("search validation rejects duplicate, oversized and out-of-range values", () => {
  for (const value of ["-1", "100001", "1.5", ["0", "25"]]) assert.throws(() => pageOffset(value));
  assert.equal(pageOffset("100000"), 100000);
  assert.throws(() => membershipFilters({ memberQ: "x".repeat(101) }));
  assert.throws(() => membershipFilters({ status: "paid" }));
  assert.equal(membershipFilters({ memberQ: "  Sam  " }).memberQ, "Sam");
});

function requester({ memberValue = member, context = organization, failure, plans = [plan] } = {}) {
  const calls = [];
  const request = async (input) => {
    calls.push(input.path);
    if (failure) return { ok: false, failure };
    const value = input.path.startsWith("/members/") ? memberValue : { items: plans, limit: 100, offset: 0, hasMore: false };
    try { return { ok: true, data: input.validateResponse(value), organization: context, organizationId }; }
    catch { return { ok: false, failure: "contract-error" }; }
  };
  return { request, calls };
}
const input = { organizationId, memberId: member.id, siteId: "", planQ: "Monthly" };

test("prefill derives the site from the authorized member and loads only active plans", async () => {
  const { request, calls } = requester();
  const result = await loadPrefilledCreation(request, input);
  assert.equal(result.ok, true);
  assert.equal(result.member.siteId, member.siteId);
  assert.equal(result.plans[0].id, plan.id);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /include=membership-summary/);
  assert.match(calls[1], /isActive=true/);
  assert.match(calls[1], /memberId=/, "the offers of the member come with the plans");
});

test("prefill starts the member and plan reads together and keeps member failure precedence", async () => {
  const started = [];
  const resolvers = new Map();
  const request = (input) => {
    started.push(input.path);
    const kind = input.path.startsWith("/members/") ? "member" : "plans";
    return new Promise((resolve) => resolvers.set(kind, () => resolve(
      kind === "member" ? { ok: false, failure: "forbidden" } : { ok: false, failure: "unavailable" },
    )));
  };
  const pending = loadPrefilledCreation(request, input);
  assert.equal(started.length, 2);
  resolvers.get("member")();
  assert.deepEqual(await pending, { ok: false, failure: "forbidden" });
  resolvers.get("plans")();
});

test("prefill denies inactive members, revoked access, foreign IDs, site tampering and suspension", async () => {
  const cases = [
    [{ memberValue: { ...member, status: "inactive" } }, input, "conflict"],
    [{ failure: "forbidden" }, input, "forbidden"],
    [{ memberValue: { ...member, organizationId: id(99) } }, input, "contract-error"],
    [{}, { ...input, memberId: id(99) }, "contract-error"],
    [{}, { ...input, siteId: id(99) }, "validation"],
    [{ context: { ...organization, status: "suspended", sites: [] } }, input, "organization-inactive"],
    [{ context: { ...organization, role: "manager", sites: [] } }, input, "forbidden"],
  ];
  for (const [options, selection, failure] of cases) {
    const { request, calls } = requester(options);
    assert.deepEqual(await loadPrefilledCreation(request, selection), { ok: false, failure });
    assert.equal(calls.length, 2);
  }
});

test("prefill never offers inactive or foreign plans", async () => {
  for (const changes of [{ organizationId: id(99) }, { isActive: false }]) {
    const { request } = requester({ plans: [{ ...plan, ...changes }] });
    assert.deepEqual(await loadPrefilledCreation(request, input), { ok: false, failure: "contract-error" });
  }
});
