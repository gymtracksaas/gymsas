import test from "node:test";
import assert from "node:assert/strict";

import { createCustomerApiRequester } from "../../../lib/api/customer-api.ts";
import { createMembership, updateMembership } from "./mutations.ts";
import { membershipFormFields, membershipWriteRefusalMessage } from "./contracts.ts";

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
  startDate: "2026-10-01", endDate: "2026-10-31", status: "active",
  createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
};

const site = { id: siteId, name: "Centre", timezone: "Africa/Casablanca" };
const owner = { id: organizationId, name: "Gym", role: "owner", status: "active", sites: [site] };
const custom = (permissions) => ({
  ...owner,
  role: "custom",
  customRole: { id: id(9), name: "Membership role", permissions },
});
const creator = custom(["memberships.create", "memberships.read", "members.read", "plans.read"]);
const createOnly = custom(["memberships.create"]);
const editor = custom(["memberships.read", "memberships.update"]);

/**
 * A requester that behaves like the real adapter: the feature rule runs on
 * the context the requester holds before the request is dispatched, and a rule
 * that refuses stops it without a call. `refusal` answers one method (or every
 * method when no method is named), `response` replaces the answered body.
 *
 * It also records the outcome metadata the adapter records, because that is
 * what tells a refusal the web decided itself from one the API sent after the
 * request left the browser.
 */
function requester({ organization = owner, refusal = null, contextUnavailable = false, response = null } = {}) {
  const calls = [];
  const request = async (input) => {
    const method = input.method ?? "GET";
    const mutation = method === "POST" || method === "PATCH";
    calls.push({ path: input.path, method, body: input.body });
    if (contextUnavailable) {
      return { ok: false, failure: "forbidden", ...(mutation ? { mutationOutcome: "not-dispatched" } : {}) };
    }
    if (input.authorizeOrganization && !input.authorizeOrganization(organization)) {
      // The rule refused: the request never left the browser.
      return { ok: false, failure: "forbidden", ...(mutation ? { mutationOutcome: "not-dispatched" } : {}) };
    }
    if (refusal && (!refusal.method || refusal.method === method)) {
      // The request was dispatched and the API refused it.
      return { ok: false, failure: refusal.failure, ...(mutation ? { mutationOutcome: "rejected" } : {}) };
    }
    const value = response ?? (method === "GET" ? membership : { ...membership, ...(input.body ?? {}) });
    try {
      return { ok: true, data: input.validateResponse(value), organization, organizationId };
    } catch {
      return { ok: false, failure: "contract-error" };
    }
  };
  return { request: Object.assign(request, { mutate: (input) => mutate(request, input) }), calls };
}

/** Like the adapter's API-authoritative write: no context rule and no organization in the result. */
async function mutate(request, input) {
  assert.equal("authorizeOrganization" in input, false, "an API-authoritative write carries no context rule");
  const { organization: _organization, ...result } = await request(input);
  return result;
}

const fields = { planId, startDate: membership.startDate, endDate: membership.endDate, status: "active" };

const savedCalls = [
  `GET ${API_URL}/memberships/${membershipId}`,
  `PATCH ${API_URL}/memberships/${membershipId}`,
];

/** The real adapter over an API that returns the selected workspace with each read. */
function adapter(organization, patch) {
  const calls = [];
  const fetcher = async (url, init) => {
    const method = init.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (method === "PATCH") return patch();
    return Response.json(
      {
        data: membership,
        workspace: {
          user: { id: userId, email: "staff@example.test" },
          organization: { ...organization, cashPinRequired: false, hasCashPin: false },
          organizationCount: 1,
          platformAdmin: false,
        },
      },
      { headers: { "x-gymtrack-workspace": "selected" } },
    );
  };
  const request = createCustomerApiRequester({
    resolveAuth: async () => ({ user: { id: userId, email: "staff@example.test" }, accessToken: "verified-token" }),
    fetcher,
  });
  return { request, calls };
}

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

test("a custom role refused by the API is told what it cannot do, not that it has no access", async () => {
  // A role that holds the create action but not the co-grants the API
  // requires: the rule refuses it before dispatch, and the message names the
  // missing capability instead of the organization.
  const withoutCoGrants = requester({ organization: createOnly });
  const refused = await createMembership(withoutCoGrants.request, {
    organizationId, siteId, memberId, fields,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.message, "Your role cannot create memberships in this organization.");
  assert.equal(withoutCoGrants.calls.length, 1, "one attempt is recorded; the fake requester records the attempt before the rule refuses it");

  // A role that holds every grant but is not assigned the site: the rule
  // refuses before dispatch, and the site is the reason.
  const elsewhere = requester({
    organization: { ...creator, sites: [{ id: "00000000-0000-4000-8000-000000000008", name: "Other", timezone: "Africa/Casablanca" }] },
  });
  const siteScoped = await createMembership(elsewhere.request, {
    organizationId, siteId, memberId, fields,
  });
  assert.equal(siteScoped.ok, false);
  assert.equal(siteScoped.message, "Your role cannot create a membership at this site.");

  // A role that holds every grant the creation needs and is still refused by
  // the API: the request WAS dispatched, so the context does not explain the
  // refusal and the web must not blame the site. It says the access changed.
  const refusedByApi = requester({ organization: creator, refusal: { failure: "forbidden" } });
  const dispatched = await createMembership(refusedByApi.request, {
    organizationId, siteId, memberId, fields,
  });
  assert.equal(dispatched.ok, false);
  assert.match(dispatched.message, /access to memberships changed/);
  assert.doesNotMatch(dispatched.message, /at this site/);

  // A legacy role is refused the same way when the request was dispatched.
  const legacy = requester({ organization: owner, refusal: { failure: "forbidden" } });
  const legacyRefusal = await createMembership(legacy.request, {
    organizationId, siteId, memberId, fields,
  });
  assert.equal(legacyRefusal.ok, false);
  assert.match(legacyRefusal.message, /access to memberships changed/);

  // A refusal whose context could not be read keeps the generic wording: the
  // web never invents an authorization conclusion it cannot prove.
  const unreadable = requester({ contextUnavailable: true });
  const generic = await createMembership(unreadable.request, {
    organizationId, siteId, memberId, fields,
  });
  assert.equal(generic.ok, false);
  assert.equal(generic.message, "You do not have access to this organization or site.");
});

test("a refused create never leaves the browser", async () => {
  // The real adapter, not the fake one: the feature rule runs on the fresh
  // context, and a rule that refuses stops the request before the transport
  // is reached. The transport therefore sees the context read and nothing
  // else.
  await withApiEnv(async () => {
    const calls = [];
    const fetcher = async (url, init) => {
      calls.push(`${init.method ?? "GET"} ${url}`);
      if (url.endsWith("/v1/me/context")) {
        return Response.json({
          user: { id: userId, email: "staff@example.test" },
          organizations: [createOnly],
          platformAdmin: false,
        });
      }
      return Response.json(membership);
    };
    const request = createCustomerApiRequester({
      resolveAuth: async () => ({ user: { id: userId, email: "staff@example.test" }, accessToken: "verified-token" }),
      fetcher,
    });
    const refused = await createMembership(request, { organizationId, siteId, memberId, fields });
    assert.equal(refused.ok, false);
    assert.equal(refused.message, "Your role cannot create memberships in this organization.");
    assert.deepEqual(calls, [`GET ${API_URL}/v1/me/context`], "the write is never dispatched");
  });
});

test("a create refused for a non-active organization names the organization", async () => {
  // The organization is read-only, so the refusal is about the organization
  // and not about the site or about the role's grants: the role holds every
  // grant the creation needs.
  const inactive = requester({ organization: { ...creator, status: "suspended" } });
  const refused = await createMembership(inactive.request, {
    organizationId, siteId, memberId, fields,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.message, "This organization is read-only while it is inactive.");

  // The same holds for a legacy role: a non-active organization refuses
  // every write, for every role.
  const legacy = requester({ organization: { ...owner, status: "suspended" } });
  const legacyRefused = await createMembership(legacy.request, {
    organizationId, siteId, memberId, fields,
  });
  assert.equal(legacyRefused.ok, false);
  assert.equal(legacyRefused.message, "This organization is read-only while it is inactive.");
});

test("a create refused in a non-active organization names the missing grant first", async () => {
  // The API checks the role's grants before the organization state, so a role
  // that lacks one of the four create grants is told which capability it
  // lacks. The organization state alone would not be the reason it was
  // refused, so it must not be the reason it is told.
  const inactive = requester({ organization: { ...createOnly, status: "suspended" } });
  const refused = await createMembership(inactive.request, {
    organizationId, siteId, memberId, fields,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.message, "Your role cannot create memberships in this organization.");
});

test("an update refusal names the reason the API would answer", async () => {
  const statusFields = {
    planId: membership.planId, startDate: membership.startDate,
    endDate: membership.endDate, status: "suspended",
  };

  // A role that holds the update grants: the organization is read-only, and
  // the API answers the same condition with ORGANIZATION_NOT_ACTIVE.
  const inactive = requester({ organization: { ...editor, status: "suspended" } });
  const refused = await updateMembership(inactive.request, {
    organizationId, membershipId, fields: statusFields,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.message, "This organization is read-only while it is inactive.");

  // A role that lacks one of the update grants is told which capability it
  // lacks: the API checks the grants before the organization state.
  const withoutUpdate = requester({ organization: { ...custom(["memberships.read"]), status: "suspended" } });
  const grantRefused = await updateMembership(withoutUpdate.request, {
    organizationId, membershipId, fields: statusFields,
  });
  assert.equal(grantRefused.ok, false);
  assert.equal(grantRefused.message, "Your role cannot edit memberships in this organization.");

  // A legacy role is refused the same way in a non-active organization: the
  // API answers ORGANIZATION_NOT_ACTIVE for every role, and the legacy
  // wording named the site, which was never the reason.
  const legacy = requester({ organization: { ...owner, status: "suspended" } });
  const legacyRefused = await updateMembership(legacy.request, {
    organizationId, membershipId, fields: statusFields,
  });
  assert.equal(legacyRefused.ok, false);
  assert.equal(legacyRefused.message, "This organization is read-only while it is inactive.");

  // An active organization and a site the role is not assigned to: the
  // refusal is site-scoped, and it keeps the historical wording.
  const elsewhere = requester({
    organization: { ...editor, sites: [{ id: id(7), name: "Other", timezone: "Africa/Casablanca" }] },
  });
  const siteRefused = await updateMembership(elsewhere.request, {
    organizationId, membershipId, fields: statusFields,
  });
  assert.equal(siteRefused.ok, false);
  assert.equal(siteRefused.message, "You cannot edit memberships at this site.");
});

test("a created membership is confirmed against the submitted agreement", async () => {
  const { request, calls } = requester({ organization: creator });
  const created = await createMembership(request, { organizationId, siteId, memberId, fields });
  assert.equal(created.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, { siteId, memberId, ...fields });

  // A response that does not match the submitted agreement is never reported
  // as a success: the write stays uncertain.
  const mismatched = requester({ organization: creator, response: membership });
  const wrong = await createMembership(mismatched.request, {
    organizationId, siteId, memberId, fields: { ...fields, status: "suspended" },
  });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.outcomeUnknown, true);
});

test("the agreement-locked form submits the recorded agreement, so the update is a status-only change", async () => {
  // The locked form submits the recorded plan and the recorded dates as
  // read-only values, and only the status changes.
  const form = new FormData();
  form.set("organizationId", organizationId);
  form.set("membershipId", membershipId);
  form.set("planId", membership.planId);
  form.set("startDate", membership.startDate);
  form.set("endDate", membership.endDate);
  form.set("status", "suspended");
  const submitted = membershipFormFields(form);
  assert.deepEqual(submitted, {
    planId: membership.planId, startDate: membership.startDate, endDate: membership.endDate, status: "suspended",
  });

  const { request, calls } = requester({ organization: editor });
  const updated = await updateMembership(request, { organizationId, membershipId, fields: submitted });
  assert.equal(updated.ok, true);
  assert.equal(calls.length, 2, "the record is read back before it is written");
  assert.equal(calls[1].method, "PATCH");
  // The plan is not named, so the API is never asked for the plans.read
  // co-grant a plan-named request needs, and the unchanged dates are not a
  // change the agreement guard would refuse.
  assert.deepEqual(calls[1].body, {
    startDate: membership.startDate, endDate: membership.endDate, status: "suspended",
  });
  assert.equal("planId" in calls[1].body, false);
});

test("a role that may not change the plan never sends a plan-named request", async () => {
  const { request, calls } = requester({ organization: editor });
  const refused = await updateMembership(request, {
    organizationId,
    membershipId,
    fields: { planId: id(6), startDate: membership.startDate, endDate: membership.endDate, status: "active" },
  });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /recorded status only/);
  assert.equal(calls.length, 1, "no write is dispatched for a refused agreement correction");
});

test("a PATCH the API refuses is described by what the requester can account for", async () => {
  const statusFields = {
    planId: membership.planId, startDate: membership.startDate,
    endDate: membership.endDate, status: "suspended",
  };

  // The real adapter, with the workspace the API returns with the record. The
  // read-back already shows the missing grant, so nothing is written and no
  // separate context is read.
  await withApiEnv(async () => {
    const { request, calls } = adapter(custom(["memberships.read"]));
    const refused = await updateMembership(request, { organizationId, membershipId, fields: statusFields });
    assert.equal(refused.ok, false);
    assert.equal(refused.message, "Your role cannot edit memberships in this organization.");
    assert.deepEqual(calls, [`GET ${API_URL}/memberships/${membershipId}`]);
  });

  // The access changed on the SERVER after the read-back: the write is
  // dispatched once, the API refuses it, and the web says the access changed
  // instead of naming a reason it cannot prove.
  await withApiEnv(async () => {
    const { request, calls } = adapter(editor, () => Response.json(
      { statusCode: 403, error: "Forbidden", code: "FORBIDDEN", message: "Access denied" }, { status: 403 },
    ));
    const unexplained = await updateMembership(request, { organizationId, membershipId, fields: statusFields });
    assert.equal(unexplained.ok, false);
    assert.match(unexplained.message, /access to memberships changed/);
    assert.doesNotMatch(unexplained.message, /recorded status only/);
    assert.deepEqual(calls, savedCalls);
  });

  // The organization was suspended after the read-back.
  await withApiEnv(async () => {
    const { request, calls } = adapter(editor, () => Response.json(
      { statusCode: 409, error: "Conflict", code: "ORGANIZATION_NOT_ACTIVE", message: "Organization is not active" }, { status: 409 },
    ));
    const suspended = await updateMembership(request, { organizationId, membershipId, fields: statusFields });
    assert.deepEqual(suspended, { ok: false, message: "This organization is read-only while it is inactive." });
    assert.deepEqual(calls, savedCalls);
  });

  // A legacy role is refused the same way: the context it holds still allows
  // the write, so the refusal is described as a change in access rather than
  // by a reason the web cannot prove.
  const legacy = requester({ organization: owner, refusal: { method: "PATCH", failure: "forbidden" } });
  const legacyRefusal = await updateMembership(legacy.request, {
    organizationId, membershipId, fields: statusFields,
  });
  assert.equal(legacyRefusal.ok, false);
  assert.match(legacyRefusal.message, /access to memberships changed/);
  assert.equal(legacy.calls.length, 2, "the write is attempted exactly once and never resubmitted");
});

test("a membership save is one read-back and one PATCH, and a lost answer is never sent twice", async () => {
  await withApiEnv(async () => {
    const submitted = { ...fields, status: "suspended" };
    const saved = adapter(editor, () => Response.json({ ...membership, status: "suspended" }));
    const outcome = await updateMembership(saved.request, { organizationId, membershipId, fields: submitted });
    assert.equal(outcome.ok, true);
    assert.deepEqual(saved.calls, savedCalls, "no separate context read");

    const lost = adapter(editor, () => { throw new TypeError("fetch failed"); });
    const unknown = await updateMembership(lost.request, { organizationId, membershipId, fields: submitted });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.outcomeUnknown, true);
    assert.match(unknown.message, /could not confirm/);
    assert.deepEqual(lost.calls, savedCalls);
  });
});

/**
 * The create path's PREVIOUS decision, kept as a witness.
 *
 * It attributed every 403 to the cached context, including one the API sent
 * after the request had left the browser, so a revoked permission was
 * explained as a site problem.
 */
function previousCreateMessage(organization, failure) {
  if (failure !== "forbidden" || organization === undefined) return "not-applicable";
  return membershipWriteRefusalMessage(organization, "create");
}

test("a create the API refuses after the context was resolved is described as a change in access", async () => {
  // The real adapter, not the fake one. The context says the role may create
  // at that site, so the request IS dispatched; the API then answers 403,
  // which is what a permission revoked between the context being resolved and
  // the request arriving looks like. The cached context cannot explain that
  // refusal, so the web must not blame the site: it says the access changed.
  await withApiEnv(async () => {
    const calls = [];
    const fetcher = async (url, init) => {
      calls.push(`${init.method ?? "GET"} ${url}`);
      if (url.endsWith("/v1/me/context")) {
        return Response.json({
          user: { id: userId, email: "staff@example.test" },
          organizations: [creator],
          platformAdmin: false,
        });
      }
      return Response.json(
        { statusCode: 403, error: "Forbidden", code: "FORBIDDEN", message: "Access denied" },
        { status: 403 },
      );
    };
    const request = createCustomerApiRequester({
      resolveAuth: async () => ({ user: { id: userId, email: "staff@example.test" }, accessToken: "verified-token" }),
      fetcher,
    });
    const refused = await createMembership(request, { organizationId, siteId, memberId, fields });
    assert.equal(refused.ok, false);
    assert.match(refused.message, /access to memberships changed/);
    assert.doesNotMatch(refused.message, /cannot create a membership at this site/);
    assert.doesNotMatch(refused.message, /cannot create memberships in this organization/);
    assert.deepEqual(
      calls.filter((call) => call.startsWith("POST")),
      [`POST ${API_URL}/memberships`],
      "the write is attempted exactly once and never resubmitted",
    );

    // The previous decision blamed the site for exactly this refusal, even
    // though the request was dispatched and the context cannot explain it.
    assert.equal(
      previousCreateMessage(creator, "forbidden"),
      "Your role cannot create a membership at this site.",
    );
  });
});

test("an uncertain write blocks the form instead of reporting a success", async () => {
  const { request } = requester({ organization: creator, refusal: { failure: "uncertain-mutation" } });
  const outcome = await createMembership(request, { organizationId, siteId, memberId, fields });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.outcomeUnknown, true);
  assert.match(outcome.message, /could not confirm/);
});
