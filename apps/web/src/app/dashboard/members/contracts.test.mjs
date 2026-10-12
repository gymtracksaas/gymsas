import test from "node:test";
import assert from "node:assert/strict";

import { canManageMemberSite, validateMember, validateMemberPage } from "./contracts.ts";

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

test("only active assigned sites in active organizations can mutate members", () => {
  const activeOwner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [{ id: SITE_A, name: "A", isActive: true }] };
  const activeManager = { ...activeOwner, role: "manager" };
  assert.equal(canManageMemberSite(activeOwner, SITE_A), true);
  assert.equal(canManageMemberSite(activeManager, SITE_A), true);
  assert.equal(canManageMemberSite(activeManager, "00000000-0000-4000-8000-000000000022"), false);
  assert.equal(canManageMemberSite({ ...activeManager, sites: [{ ...activeManager.sites[0], isActive: false }] }, SITE_A), false);
  assert.equal(canManageMemberSite({ ...activeManager, status: "suspended", sites: [] }, SITE_A), false);
  assert.equal(canManageMemberSite({ ...activeOwner, status: "provisioning" }, SITE_A), false);
});
