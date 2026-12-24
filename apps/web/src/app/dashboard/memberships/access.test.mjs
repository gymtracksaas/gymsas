import test from "node:test";
import assert from "node:assert/strict";

import { createCustomerApiRequester } from "../../../lib/api/customer-api.ts";
import { canReadMemberships, membershipRelationLabel, membershipRelationOutcome } from "./contracts.ts";
import { membershipRelationsPageValidator } from "./relations.ts";
import { MEMBERSHIP_PAGE_SIZE } from "./navigation.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const organizationId = id(1);
const siteId = id(2);
const memberId = id(3);
const planId = id(4);
const membershipId = id(5);
const userId = id(10);
const API_URL = "https://api.example.test";

const membership = {
  id: membershipId, organizationId, siteId, memberId, planId,
  startDate: "2026-10-16", endDate: "2026-11-15", status: "active",
  createdAt: "2026-10-16T00:00:00.000Z", updatedAt: "2026-10-16T00:00:00.000Z",
  validity: { status: "active", localDate: "2026-10-16", timezone: "UTC", evaluatedAt: "2026-10-16T12:00:00.000Z" },
  member: { id: memberId, firstName: "Sam", lastName: "Test" },
  plan: { id: planId, name: "Monthly" },
};

const site = { id: siteId, name: "Centre", timezone: "Africa/Casablanca" };
const owner = { id: organizationId, name: "Gym", role: "owner", status: "active", sites: [site] };
const custom = (permissions) => ({
  ...owner,
  role: "custom",
  customRole: { id: id(9), name: "Membership role", permissions },
});

async function withApiEnv(fn) {
  const previous = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = API_URL;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previous;
  }
}

/** The request the membership list page dispatches, rule included. */
function listRequest(
  request,
  validateResponse = membershipRelationsPageValidator(
    organizationId,
    { limit: MEMBERSHIP_PAGE_SIZE, offset: 0 },
  ),
) {
  const query = new URLSearchParams({ limit: String(MEMBERSHIP_PAGE_SIZE), offset: "0", include: "relations" });
  return request({
    path: `/memberships?${query}`,
    organizationId,
    validateResponse,
    // The page's own rule: the list is a Membership read.
    authorizeOrganization: canReadMemberships,
  });
}

function api({ organization }) {
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: userId, email: "staff@example.test" },
        organizations: [organization],
        platformAdmin: false,
      });
    }
    return Response.json({ items: [membership], limit: MEMBERSHIP_PAGE_SIZE, offset: 0, hasMore: false });
  };
  const request = createCustomerApiRequester({
    resolveAuth: async () => ({ user: { id: userId, email: "staff@example.test" }, accessToken: "verified-token" }),
    fetcher,
  });
  return { request, calls };
}

test("a membership list without the read grant fails closed even though the read races the context", async () => {
  await withApiEnv(async () => {
    const reader = custom(["members.read"]);
    const { request, calls } = api({ organization: reader });
    const refused = await listRequest(request, () => {
      throw new Error("a refused response must never be validated");
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.failure, "forbidden");
    assert.equal("data" in refused, false, "the refused payload is never returned");
    assert.equal(calls.filter((url) => url.endsWith("/v1/me/context")).length, 1);
    assert.equal(calls.filter((url) => url.includes("/memberships?")).length, 1,
      "the read is dispatched alongside the context; the refusal discards its payload");

    // The same rule lets a role that holds the grant reach the API.
    const granted = custom(["memberships.read"]);
    const allowed = api({ organization: granted });
    const listed = await listRequest(allowed.request);
    assert.equal(listed.ok, true);
    assert.equal(allowed.calls.length, 2, "the list is dispatched once the rule allows it");

    // A legacy role keeps its existing access.
    const legacy = api({ organization: owner });
    const legacyList = await listRequest(legacy.request);
    assert.equal(legacyList.ok, true);
  });
});

test("a dependent relation tells a denial apart from a missing record", () => {
  assert.equal(membershipRelationOutcome("forbidden"), "denied");
  assert.equal(membershipRelationOutcome("not-found"), "missing");
  // An outage is neither: it must never be presented as an unreadable
  // relation, so the page fails on it instead of labelling it.
  for (const failure of ["unavailable", "contract-error", "validation", "unauthenticated", "conflict"]) {
    assert.equal(membershipRelationOutcome(failure), "failed");
    assert.throws(() => membershipRelationLabel(failure, "member"));
  }

  assert.equal(membershipRelationLabel("forbidden", "member"), "Membre non visible pour votre rôle");
  assert.equal(membershipRelationLabel("forbidden", "plan"), "Formule non visible pour votre rôle");
  assert.equal(membershipRelationLabel("forbidden", "duration"), "Non visible pour votre rôle");
  assert.equal(membershipRelationLabel("not-found", "member"), "Membre indisponible");
  assert.equal(membershipRelationLabel("not-found", "plan"), "Formule indisponible");
  assert.equal(membershipRelationLabel("not-found", "duration"), "Indisponible");
});
