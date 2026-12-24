import test from "node:test";
import assert from "node:assert/strict";

import { createCustomerApiRequester } from "../../../lib/api/customer-api.ts";
import { submitRole } from "./mutations.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const organizationId = id(1);
const userId = id(10);
const roleId = id(80);
const API_URL = "https://api.example.test";

const owner = {
  id: organizationId,
  name: "Gym",
  role: "owner",
  status: "active",
  sites: [],
};

const created = {
  id: roleId,
  organizationId,
  name: "Front desk",
  catalogVersion: 1,
  permissions: ["members.read"],
  createdAt: "2026-10-21T09:00:00.000Z",
};

const input = {
  organizationId,
  name: "Front desk",
  permissions: ["members.read"],
};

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

/**
 * The real requester with a recording fetcher.
 *
 * `organizations` is what the verified context answers, and `respond` decides
 * what the API answers to the write itself. Every call is recorded, so a
 * refusal that never left the browser is distinguishable from one the API
 * sent after the request was dispatched.
 */
function harness({ organizations = [owner], respond }) {
  const calls = [];
  const fetcher = async (url, init) => {
    const method = init.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: userId, email: "owner@example.test" },
        organizations,
        platformAdmin: false,
      });
    }
    return respond(method, url, init);
  };
  const request = createCustomerApiRequester({
    resolveAuth: async () => ({
      user: { id: userId, email: "owner@example.test" },
      accessToken: "verified-token",
    }),
    fetcher,
  });
  return { request, calls };
}

const posts = (calls) => calls.filter((call) => call.startsWith("POST"));

test("a timeout leaves the outcome unresolved and the entered values intact", async () => {
  await withApiEnv(async () => {
    const { request, calls } = harness({
      respond: async () => {
        // The transport sees a rejected request: a timeout or a dropped
        // connection, with no answer about the write.
        throw new Error("The request timed out");
      },
    });
    const outcome = await submitRole(request, input, { message: null });

    assert.equal(outcome.ok, false);
    assert.equal(outcome.outcomeUnknown, true, "the write may or may not have been applied");
    assert.match(outcome.message, /pas pu confirmer/i);
    assert.doesNotMatch(outcome.message, /recharge/i);
    // What the Owner entered is preserved, so nothing is lost while the
    // outcome is unresolved.
    assert.equal(outcome.name, "Front desk");
    assert.deepEqual(outcome.permissions, ["members.read"]);
    assert.equal(posts(calls).length, 1, "the write is attempted exactly once");
  });
});

test("a server error leaves the outcome unresolved", async () => {
  await withApiEnv(async () => {
    const { request, calls } = harness({
      respond: async () =>
        Response.json(
          { statusCode: 500, error: "Internal Server Error", code: "INTERNAL_ERROR", message: "Server error" },
          { status: 500 },
        ),
    });
    const outcome = await submitRole(request, input, { message: null });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.outcomeUnknown, true);
    assert.equal(outcome.name, "Front desk");
    assert.equal(posts(calls).length, 1);
  });
});

test("a success the contract does not match leaves the outcome unresolved", async () => {
  await withApiEnv(async () => {
    const { request, calls } = harness({
      respond: async () =>
        Response.json({ id: "not-a-uuid", organizationId, name: "Front desk" }, { status: 201 }),
    });
    const outcome = await submitRole(request, input, { message: null });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.outcomeUnknown, true);
    // The write may have been applied, so the answer is the unresolved one,
    // not "the service sent something odd": the role may exist.
    assert.match(outcome.message, /pas pu confirmer/i);
    assert.equal(outcome.name, "Front desk");
    assert.equal(posts(calls).length, 1);
  });
});

test("an unresolved outcome is never dispatched again from the same form", async () => {
  await withApiEnv(async () => {
    const { request, calls } = harness({
      respond: async () => {
        throw new Error("The request timed out");
      },
    });
    const first = await submitRole(request, input, { message: null });
    assert.equal(first.outcomeUnknown, true);

    // The Owner submits again without checking the role directory. The form
    // must not send a second request: the first one may have been applied.
    const second = await submitRole(request, input, {
      message: first.message,
      outcomeUnknown: true,
      name: first.name,
      permissions: first.permissions,
    });
    assert.equal(second.ok, false);
    assert.equal(second.outcomeUnknown, true);
    assert.equal(second.message, first.message);
    assert.equal(second.name, "Front desk");
    assert.equal(posts(calls).length, 1, "no second request is dispatched");
  });
});

test("an ordinary validation or conflict failure stays recoverable", async () => {
  await withApiEnv(async () => {
    const conflict = harness({
      respond: async () =>
        Response.json(
          { statusCode: 409, error: "Conflict", code: "BUSINESS_CONFLICT", message: "Conflict" },
          { status: 409 },
        ),
    });
    const refused = await submitRole(conflict.request, input, { message: null });
    assert.equal(refused.ok, false);
    assert.equal(refused.outcomeUnknown, undefined, "a refusal is not an unresolved write");
    assert.match(refused.message, /porte déjà ce nom/i);
    // The values survive, so the Owner can correct the name and submit again.
    assert.equal(refused.name, "Front desk");
    assert.deepEqual(refused.permissions, ["members.read"]);
    assert.equal(posts(conflict.calls).length, 1);

    // A rejected request is recoverable too, and the next submission is
    // dispatched.
    const invalid = harness({
      respond: async () =>
        Response.json(
          { statusCode: 400, error: "Bad Request", code: "VALIDATION_ERROR", message: "Invalid" },
          { status: 400 },
        ),
    });
    const rejected = await submitRole(invalid.request, input, { message: null });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.outcomeUnknown, undefined);
    assert.match(rejected.message, /le nom et les autorisations du rôle/i);
  });
});

test("a successful create is confirmed and returns the created role", async () => {
  await withApiEnv(async () => {
    const { request, calls } = harness({
      respond: async () => Response.json(created, { status: 201 }),
    });
    const outcome = await submitRole(request, input, { message: null });
    assert.equal(outcome.ok, true);
    assert.equal(outcome.role.id, roleId);
    assert.equal(outcome.organizationId, organizationId);
    assert.equal(posts(calls).length, 1);
  });
});

test("a suspended or provisioning Owner is told the organization is read-only", async () => {
  for (const status of ["suspended", "provisioning"]) {
    await withApiEnv(async () => {
      const { request, calls } = harness({
        organizations: [{ ...owner, status }],
        respond: async () => {
          throw new Error("the write must never be dispatched");
        },
      });
      const outcome = await submitRole(request, input, { message: null });
      assert.equal(outcome.ok, false);
      assert.match(outcome.message, /lecture seule/i);
      assert.doesNotMatch(outcome.message, /Seul un propriétaire/);
      assert.equal(posts(calls).length, 0, "the write is never dispatched");
    });
  }
});

test("a caller who is not the Owner is told that role administration is not theirs", async () => {
  await withApiEnv(async () => {
    const { request, calls } = harness({
      organizations: [{ ...owner, role: "manager" }],
      respond: async () => {
        throw new Error("the write must never be dispatched");
      },
    });
    const outcome = await submitRole(request, input, { message: null });
    assert.equal(outcome.ok, false);
    assert.match(outcome.message, /Seul un propriétaire/i);
    assert.doesNotMatch(outcome.message, /lecture seule/i);
    assert.equal(posts(calls).length, 0, "the write is never dispatched");
  });
});

test("an unavailable context is an outage, not a permission problem", async () => {
  await withApiEnv(async () => {
    // The context itself cannot be read: the session cannot be resolved.
    const calls = [];
    const broken = createCustomerApiRequester({
      resolveAuth: async () => {
        throw new Error("no verified session");
      },
      fetcher: async (url, init) => {
        calls.push(`${init.method ?? "GET"} ${url}`);
        throw new Error("the context cannot be read");
      },
    });
    const outcome = await submitRole(broken, input, { message: null });
    assert.equal(outcome.ok, false);
    assert.match(outcome.message, /temporairement indisponible/i);
    assert.doesNotMatch(outcome.message, /Seul un propriétaire/);
    assert.equal(outcome.outcomeUnknown, undefined, "an outage is not an unresolved write");
    assert.equal(posts(calls).length, 0, "the write is never dispatched");
  });
});

test("an organization suspended on the server answers with the inactive response", async () => {
  await withApiEnv(async () => {
    // The context says the organization is active, so the write IS dispatched;
    // the API then answers that the organization is not active. That answer
    // is the API's own and is preserved.
    const { request, calls } = harness({
      respond: async () =>
        Response.json(
          {
            statusCode: 409,
            error: "Conflict",
            code: "ORGANIZATION_NOT_ACTIVE",
            message: "Organization is not active",
          },
          { status: 409 },
        ),
    });
    const outcome = await submitRole(request, input, { message: null });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.outcomeUnknown, undefined);
    assert.match(outcome.message, /lecture seule/i);
    assert.equal(posts(calls).length, 1, "the write was dispatched and the API refused it");
  });
});

test("an Owner membership revoked after the context was read is a change in access", async () => {
  await withApiEnv(async () => {
    // The context says the caller is the Owner, so the write IS dispatched;
    // the API then refuses it. The context cannot explain that refusal - the
    // membership may have been revoked in between - so the web says the access
    // changed instead of blaming the caller or the organization.
    const { request, calls } = harness({
      respond: async () =>
        Response.json(
          { statusCode: 403, error: "Forbidden", code: "FORBIDDEN", message: "Access denied" },
          { status: 403 },
        ),
    });
    const outcome = await submitRole(request, input, { message: null });
    assert.equal(outcome.ok, false);
    assert.match(outcome.message, /accès à la gestion des rôles a changé/i);
    assert.doesNotMatch(outcome.message, /Seul un propriétaire/);
    assert.doesNotMatch(outcome.message, /lecture seule/i);
    assert.equal(posts(calls).length, 1, "the write was dispatched and the API refused it");
  });
});

test("the form refuses to submit without an organization or a name", async () => {
  await withApiEnv(async () => {
    const { request, calls } = harness({
      respond: async () => {
        throw new Error("the write must never be dispatched");
      },
    });
    const withoutOrganization = await submitRole(
      request,
      { ...input, organizationId: "" },
      { message: null },
    );
    assert.equal(withoutOrganization.ok, false);
    assert.match(withoutOrganization.message, /Choisissez une salle/i);

    const withoutName = await submitRole(request, { ...input, name: "" }, { message: null });
    assert.equal(withoutName.ok, false);
    assert.match(withoutName.message, /Saisissez le nom/i);
    assert.equal(posts(calls).length, 0, "nothing is dispatched");
  });
});
