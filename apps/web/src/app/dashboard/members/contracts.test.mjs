import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  canManageMemberSite,
  memberDetailHref,
  memberPageResponseValidator,
  memberResponseValidator,
  validateMember,
  validateMemberPage,
} from "./contracts.ts";

const ORG = "00000000-0000-4000-8000-000000000001";
const SITE_A = "00000000-0000-4000-8000-000000000021";
const MEMBER = {
  id: "00000000-0000-4000-8000-000000000055",
  organizationId: ORG,
  siteId: SITE_A,
  firstName: "Ranya",
  lastName: "Idrissi",
  phone: null,
  email: "ranya@example.test",
  status: "active",
  createdAt: "2026-10-12T12:00:00.000Z",
  updatedAt: "2026-10-12T12:00:00.000Z",
};

test("member validators accept canonical resource and bounded page contract", () => {
  assert.deepEqual(validateMember(MEMBER), MEMBER);
  assert.deepEqual(validateMemberPage({ items: [MEMBER], limit: 25, offset: 0, hasMore: false }), {
    items: [MEMBER], limit: 25, offset: 0, hasMore: false,
  });
});

test("member responses bind organization and identity and return only allowlisted fields", () => {
  const response = { ...MEMBER, internalNote: "must not reach the UI" };
  assert.deepEqual(memberResponseValidator(ORG, MEMBER.id)(response), MEMBER);
  assert.throws(() => memberResponseValidator("00000000-0000-4000-8000-000000000002")(MEMBER));
  assert.throws(() => memberResponseValidator(ORG, "00000000-0000-4000-8000-000000000056")(MEMBER));
  assert.throws(() => memberResponseValidator(ORG, MEMBER.id, "00000000-0000-4000-8000-000000000022")(MEMBER));
});

test("member page response enforces requested page bounds and organization per item", () => {
  const validate = memberPageResponseValidator(ORG, 25, 0);
  assert.deepEqual(validate({ items: [MEMBER], limit: 25, offset: 0, hasMore: false }), {
    items: [MEMBER], limit: 25, offset: 0, hasMore: false,
  });
  assert.throws(() => validate({ items: [MEMBER], limit: 50, offset: 0, hasMore: false }));
  assert.throws(() => validate({ items: [MEMBER], limit: 25, offset: 25, hasMore: false }));
  assert.throws(() => validate({ items: Array(26).fill(MEMBER), limit: 25, offset: 0, hasMore: false }));
  assert.throws(() => validate({
    items: [{ ...MEMBER, organizationId: "00000000-0000-4000-8000-000000000002" }],
    limit: 25,
    offset: 0,
    hasMore: false,
  }));
});

test("member detail destination carries only organization context, never fake mutation success", () => {
  assert.equal(memberDetailHref(MEMBER.id, ORG), `/dashboard/members/${MEMBER.id}?organization=${ORG}`);
});

test("member validators reject malformed ids, statuses, contacts, and page envelopes", () => {
  for (const invalid of [
    { ...MEMBER, organizationId: "foreign" },
    { ...MEMBER, status: "deleted" },
    { ...MEMBER, email: 7 },
    { ...MEMBER, siteId: "00000000-0000-0000-0000-000000000021" },
  ]) assert.throws(() => validateMember(invalid));
  assert.throws(() => validateMemberPage({ items: [null], limit: 25, offset: 0, hasMore: false }));
  assert.throws(() => validateMemberPage({ items: [], limit: 1000000, offset: 0, hasMore: "no" }));
});

test("context-assigned sites in active organizations can mutate members", () => {
  const activeOwner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [{ id: SITE_A, name: "A", timezone: "Africa/Casablanca" }] };
  const activeManager = { ...activeOwner, role: "manager" };
  assert.equal(canManageMemberSite(activeOwner, SITE_A), true);
  assert.equal(canManageMemberSite(activeManager, SITE_A), true);
  assert.equal(canManageMemberSite(activeManager, "00000000-0000-4000-8000-000000000022"), false);
  assert.equal(canManageMemberSite({ ...activeManager, sites: [] }, SITE_A), false);
  assert.equal(canManageMemberSite({ ...activeManager, status: "suspended", sites: [] }, SITE_A), false);
  assert.equal(canManageMemberSite({ ...activeOwner, status: "provisioning" }, SITE_A), false);
});

test("a custom role is not offered member write affordances", () => {
  // The API denies member writes for a custom role (its write routes declare no
  // action permission yet), so the UI must not imply otherwise even when the
  // role is surfaced with an assigned site.
  const activeCustom = { id: ORG, name: "Gym", role: "custom", status: "active", sites: [{ id: SITE_A, name: "A", timezone: "Africa/Casablanca" }] };
  assert.equal(canManageMemberSite(activeCustom, SITE_A), false);
  assert.equal(canManageMemberSite({ ...activeCustom, role: "manager" }, SITE_A), true);
});

test("custom-role read-only context is enforced on the member creation surface", () => {
  // /dashboard/members/new is reachable by direct URL, so the page must refuse
  // for a custom role as well as the gated list link.
  const create = readFileSync(new URL("./new/page.tsx", import.meta.url), "utf8");
  assert.match(create, /organization\.role === "custom"[\s\S]*does not include member creation/);
});
