import test from "node:test";
import assert from "node:assert/strict";

import { confirmedChangeFor, membershipAttempt, unsavedMembershipState } from "./confirmation.ts";
import { createCustomerApiRequester } from "../../../lib/api/customer-api.ts";
import { recordMembership, updateMembership } from "./mutations.ts";
import { membershipFormFields } from "./contracts.ts";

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
function requester({ organization = owner, refusal = null, response = null } = {}) {
  const calls = [];
  const request = async (input) => {
    const method = input.method ?? "GET";
    const mutation = method === "POST" || method === "PATCH";
    calls.push({ path: input.path, method, body: input.body });
    if (input.authorizeOrganization && !input.authorizeOrganization(organization)) {
      // The rule refused: the request never left the browser.
      return { ok: false, failure: "forbidden", ...(mutation ? { mutationOutcome: "not-dispatched" } : {}) };
    }
    if (refusal && (!refusal.method || refusal.method === method)) {
      // The request was dispatched and the API refused it.
      return { ok: false, failure: refusal.failure, ...(refusal.code ? { code: refusal.code } : {}), ...(mutation ? { mutationOutcome: "rejected" } : {}) };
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

async function mutate(request, input) {
  assert.equal("authorizeOrganization" in input, false, "an API-authoritative write carries no context rule");
  const { organization: _organization, ...result } = await request(input);
  return result;
}

const savedCalls = [
  `GET ${API_URL}/memberships/${membershipId}`,
  `PATCH ${API_URL}/memberships/${membershipId}`,
];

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

const recorded = { memberId, planId, startDate: membership.startDate, endDate: membership.endDate, price: "200.00", payment: "later", pin: null };
const idempotencyKey = id(20);
const record = (request, changes = {}) =>
  recordMembership(request, { organizationId, siteId, idempotencyKey, fields: { ...recorded, ...changes } });

test("an unpaid membership is saved with one request that carries the price, the dates and the choice", async () => {
  const { request, calls } = requester({ response: { id: membershipId, periodId: id(6), receipt: null } });
  assert.deepEqual(await record(request), {
    ok: true, kind: "saved", id: membershipId, periodId: id(6), receipt: null, organizationId, memberId,
  });
  const body = { ...recorded, siteId };
  delete body.pin;
  assert.deepEqual(calls, [{ path: "/memberships/record", method: "POST", body }]);

  const withPin = requester({ response: { id: membershipId, periodId: id(6), receipt: null } });
  await record(withPin.request, { payment: "cash", pin: "1234" });
  assert.equal(withPin.calls[0].body.pin, "1234");
});

test("a plan that changed while the form was open comes back with its new terms", async () => {
  const membershipChanged = {
    planId, planName: "Mensuel", price: "250.00", startDate: recorded.startDate, endDate: recorded.endDate, planActive: true,
  };
  const { request } = requester({ response: { membershipChanged } });
  assert.deepEqual(await record(request), { ok: true, kind: "changed", membershipChanged });
});

const newSiteId = id(30);
const newVersion = "b".repeat(64);
const membershipForm = (changes = {}) => {
  const data = new FormData();
  const { pin, ...fields } = recorded;
  for (const [key, entry] of Object.entries({ ...fields, siteId, pin: pin ?? "", ...changes })) data.set(key, entry);
  return data;
};
const submit = async (state, data, answer) => {
  const { request, calls } = requester(answer);
  const attempt = membershipAttempt(state, data);
  const outcome = await recordMembership(request, { organizationId, idempotencyKey, ...attempt });
  return { calls, state: unsavedMembershipState(state, attempt, outcome) };
};
const changedAnswer = (changes) => ({ response: { membershipChanged: {
  planId, planName: "Mensuel", price: "250.00", startDate: recorded.startDate, endDate: recorded.endDate, planActive: true,
  siteId: newSiteId, quote: { version: newVersion, lines: [{ kind: "membership", label: "Mensuel", quantity: 1, amountMinor: "25000" }], totalMinor: "25000" },
  ...changes,
} } });
const LOST = { refusal: { failure: "uncertain-mutation" } };

test("a retry after a lost answer sends exactly the changed price, dates and site that were confirmed", async () => {
  const asked = await submit({}, membershipForm(), changedAnswer({}));
  const change = confirmedChangeFor(asked.state, memberId);
  assert.deepEqual([change.price, change.siteId, change.quote.version], ["250.00", newSiteId, newVersion]);

  const confirmed = { price: change.price, endDate: change.endDate, siteId: change.siteId, quoteVersion: change.quote.version, payment: "cash", pin: "1234" };
  const lost = await submit(asked.state, membershipForm(confirmed), LOST);
  assert.equal(lost.state.outcomeUnknown, true);
  assert.equal(lost.state.unresolved.fields.pin, null, "the cash code is never kept");

  const locked = new FormData();
  locked.set("pin", "1234");
  const retry = await submit(lost.state, locked, LOST);
  assert.deepEqual(retry.calls, lost.calls);
  assert.deepEqual([retry.calls[0].body.price, retry.calls[0].body.siteId, retry.calls[0].body.quoteVersion], ["250.00", newSiteId, newVersion]);
});

test("a wrong cash code keeps the confirmed change and never proves that a lost payment failed", async () => {
  const wrongCode = { refusal: { failure: "validation-error", code: "CASH_CODE_INVALID" } };
  const asked = await submit({}, membershipForm(), changedAnswer({}));
  const data = membershipForm({ price: "250.00", siteId: newSiteId, quoteVersion: newVersion, payment: "cash", pin: "1234" });
  const refused = await submit(asked.state, data, wrongCode);
  assert.equal(confirmedChangeFor(refused.state, memberId).quote.version, newVersion);
  assert.equal(refused.state.membershipChanged, undefined, "the notice about the change is not repeated");
  assert.equal(refused.state.unresolved, undefined);

  const lost = await submit(refused.state, data, LOST);
  const stillLost = await submit(lost.state, data, wrongCode);
  assert.equal(stillLost.state.outcomeUnknown, true);
  assert.deepEqual(stillLost.state.unresolved, lost.state.unresolved);
  const conflict = await submit(lost.state, data, { refusal: { failure: "conflict", code: "BUSINESS_CONFLICT" } });
  assert.equal(conflict.state.unresolved, undefined, "other dates can be chosen");
  const changedAgain = await submit(lost.state, data, changedAnswer({ price: "300.00" }));
  assert.equal(changedAgain.state.unresolved, undefined);
  assert.equal(confirmedChangeFor(changedAgain.state, memberId).price, "300.00");
});

test("the site of a moved member is not used for another member", async () => {
  const { state } = await submit({}, membershipForm(), changedAnswer({}));
  assert.equal(confirmedChangeFor(state, memberId).siteId, newSiteId);
  assert.equal(confirmedChangeFor(state, id(31)), null);
  assert.equal(confirmedChangeFor({}, memberId), null);
});

test("a refused or uncertain membership tells staff what to do", async () => {
  const refusal = async (failure) => record(requester({ refusal: { failure } }).request);
  assert.match((await refusal("forbidden")).message, /accès aux abonnements a changé/);
  assert.match((await refusal("conflict")).message, /existe déjà/);
  const lost = await refusal("uncertain-mutation");
  assert.equal(lost.ok, false);
  assert.equal(lost.outcomeUnknown, true);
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
  assert.equal(refused.message, "Cette salle est en lecture seule tant qu’elle n’est pas active.");

  // A role that lacks one of the update grants is told which capability it
  // lacks: the API checks the grants before the organization state.
  const withoutUpdate = requester({ organization: { ...custom(["memberships.read"]), status: "suspended" } });
  const grantRefused = await updateMembership(withoutUpdate.request, {
    organizationId, membershipId, fields: statusFields,
  });
  assert.equal(grantRefused.ok, false);
  assert.equal(grantRefused.message, "Votre rôle ne permet pas de modifier les abonnements de cette salle.");

  // A legacy role is refused the same way in a non-active organization: the
  // API answers ORGANIZATION_NOT_ACTIVE for every role, and the legacy
  // wording named the site, which was never the reason.
  const legacy = requester({ organization: { ...owner, status: "suspended" } });
  const legacyRefused = await updateMembership(legacy.request, {
    organizationId, membershipId, fields: statusFields,
  });
  assert.equal(legacyRefused.ok, false);
  assert.equal(legacyRefused.message, "Cette salle est en lecture seule tant qu’elle n’est pas active.");

  // An active organization and a site the role is not assigned to: the
  // refusal is site-scoped, and it keeps the historical wording.
  const elsewhere = requester({
    organization: { ...editor, sites: [{ id: id(7), name: "Other", timezone: "Africa/Casablanca" }] },
  });
  const siteRefused = await updateMembership(elsewhere.request, {
    organizationId, membershipId, fields: statusFields,
  });
  assert.equal(siteRefused.ok, false);
  assert.equal(siteRefused.message, "Vous ne pouvez pas modifier les abonnements de ce site.");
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
  assert.match(refused.message, /seulement le statut enregistré/);
  assert.equal(calls.length, 1, "no write is dispatched for a refused agreement correction");
});

test("a PATCH the API refuses is described by what the requester can account for", async () => {
  const statusFields = {
    planId: membership.planId, startDate: membership.startDate,
    endDate: membership.endDate, status: "suspended",
  };

  await withApiEnv(async () => {
    const { request, calls } = adapter(custom(["memberships.read"]));
    const refused = await updateMembership(request, { organizationId, membershipId, fields: statusFields });
    assert.equal(refused.ok, false);
    assert.equal(refused.message, "Votre rôle ne permet pas de modifier les abonnements de cette salle.");
    assert.deepEqual(calls, [`GET ${API_URL}/memberships/${membershipId}`]);
  });

  await withApiEnv(async () => {
    const { request, calls } = adapter(editor, () => Response.json(
      { statusCode: 403, error: "Forbidden", code: "FORBIDDEN", message: "Access denied" }, { status: 403 },
    ));
    const unexplained = await updateMembership(request, { organizationId, membershipId, fields: statusFields });
    assert.equal(unexplained.ok, false);
    assert.match(unexplained.message, /accès aux abonnements a changé/);
    assert.doesNotMatch(unexplained.message, /seulement le statut enregistré/);
    assert.deepEqual(calls, savedCalls);
  });

  await withApiEnv(async () => {
    const { request, calls } = adapter(editor, () => Response.json(
      { statusCode: 409, error: "Conflict", code: "ORGANIZATION_NOT_ACTIVE", message: "Organization is not active" }, { status: 409 },
    ));
    const suspended = await updateMembership(request, { organizationId, membershipId, fields: statusFields });
    assert.deepEqual(suspended, { ok: false, message: "Cette salle est en lecture seule tant qu’elle n’est pas active." });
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
  assert.match(legacyRefusal.message, /accès aux abonnements a changé/);
  assert.equal(legacy.calls.length, 2, "the write is attempted exactly once and never resubmitted");
});

test("a membership save is one read-back and one PATCH, and a lost answer is never sent twice", async () => {
  await withApiEnv(async () => {
    const submitted = { planId, startDate: membership.startDate, endDate: membership.endDate, status: "suspended" };
    const saved = adapter(editor, () => Response.json({ ...membership, status: "suspended" }));
    const outcome = await updateMembership(saved.request, { organizationId, membershipId, fields: submitted });
    assert.equal(outcome.ok, true);
    assert.deepEqual(saved.calls, savedCalls, "no separate context read");

    const lost = adapter(editor, () => { throw new TypeError("fetch failed"); });
    const unknown = await updateMembership(lost.request, { organizationId, membershipId, fields: submitted });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.outcomeUnknown, true);
    assert.match(unknown.message, /pas pu confirmer/);
    assert.deepEqual(lost.calls, savedCalls);
  });
});

test("a retry after a lost answer sends the same changed price and reason", async () => {
  const priced = { payment: "cash", finalPrice: "150", priceReason: "Famille du coach" };
  const lost = await submit({}, membershipForm(priced), LOST);
  assert.deepEqual([lost.calls[0].body.price, lost.calls[0].body.priceChange], ["200.00", { price: "150.00", reason: "Famille du coach" }]);
  assert.deepEqual((await submit(lost.state, new FormData(), LOST)).calls, lost.calls);
  const refused = await submit({}, membershipForm(priced), { refusal: { failure: "forbidden", code: "FORBIDDEN" } });
  assert.match(refused.state.message, /prix modifié/);
  assert.equal(membershipAttempt({}, membershipForm({ ...priced, payment: "later" })), null);
});

test("a retry after a lost answer sends the same offer, even when it has left the form", async () => {
  const offer = { payment: "later", offerId: "00000000-0000-4000-8000-000000000040", quoteVersion: "a".repeat(64) };
  const lost = await submit({}, membershipForm(offer), LOST);
  assert.deepEqual([lost.calls[0].body.offerId, lost.calls[0].body.quoteVersion], [offer.offerId, offer.quoteVersion]);
  assert.deepEqual((await submit(lost.state, new FormData(), LOST)).calls, lost.calls);
  assert.equal(membershipAttempt({}, membershipForm({ ...offer, quoteVersion: "" })), null);
});
