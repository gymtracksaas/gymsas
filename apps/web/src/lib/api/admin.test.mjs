import test from "node:test";
import assert from "node:assert/strict";

import {
  ADMIN_APPLICATIONS_PATH,
  ADMIN_ORGANIZATIONS_PATH,
  ADMIN_OVERVIEW_MAX_INFLIGHT_REQUESTS,
  AdminApiError,
  AdminApprovalConflictError,
  AdminContractError,
  activateAdminOrganization,
  adminApiErrorMessage,
  adminApplicationApprovePath,
  adminApplicationProvisioningPath,
  adminApplicationRetryPath,
  adminLifecycleCommands,
  adminOrganizationPath,
  adminSitePath,
  approveAdminApplication,
  buildApproveApplicationBody,
  buildCreateOrganizationBody,
  buildCreateSiteBody,
  buildOwnerInvitationBody,
  buildUpdateOrganizationBody,
  buildUpdateSiteBody,
  canRequestAdminActivation,
  createAdminOrganization,
  createAdminSite,
  describeAdminOwnerState,
  describeAdminSetupState,
  describeAdminSiteState,
  describeReadinessRequirement,
  formatAdminLifecycleStatus,
  getAdminApplication,
  getAdminApplicationProvisioning,
  getAdminOrganizationReadiness,
  listAdminApplications,
  isAdminSessionFailure,
  issueOwnerInvitation,
  listAdminOrganizations,
  listAdminSites,
  loadAdminOrganizationOverviews,
  loadAdminOrganizationWorkspace,
  normalizeAdminApplication,
  normalizeAdminApprovalView,
  normalizeAdminOrganization,
  normalizeAdminProvisioningState,
  normalizeCreatedOwnerInvitation,
  normalizeOrganizationReadiness,
  normalizeOwnerInvitations,
  rejectAdminApplication,
  retryAdminApplicationProvisioning,
  revokeOwnerInvitation,
  suspendAdminOrganization,
  updateAdminOrganization,
  updateAdminSite,
} from "./admin.ts";
import { VERCEL_PROTECTION_BYPASS_HEADER } from "./server-api.ts";

const ADMIN_BYPASS_HEADER = VERCEL_PROTECTION_BYPASS_HEADER;

// ---------------------------------------------------------------------------
// Test harness. Every test injects a fetcher and an auth resolver: no test in
// this file can reach the network, real or mocked-at-the-edge.
// ---------------------------------------------------------------------------

const BYPASS_SECRET = "server-only-bypass-sentinel";
const BEARER = "supabase-jwt-sentinel";

// The canonical transport requires an identified user as well as a token, so
// the injected auth snapshot carries both.
const authenticated = {
  user: { id: "admin-user-1", email: "admin@example.test" },
  accessToken: BEARER,
};

/**
 * Set env for the duration of an async body and restore it afterwards.
 * Async-aware: the restore must happen after the awaited work, otherwise a
 * concurrent test would see the previous process env.
 */
async function withEnv(env, run) {
  const previous = {};
  for (const key of Object.keys(env)) previous[key] = process.env[key];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const API_ENV = {
  NEXT_PUBLIC_API_URL: "https://api.example.test",
  GYMTRACK_API_PROTECTION_BYPASS_SECRET: BYPASS_SECRET,
};

/** Records every outbound call and replies from a scripted route table. */
function recorder(routes) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    const route = routes[url];
    if (!route) throw new Error(`unexpected outbound call: ${url}`);
    if (typeof route === "function") return route(init);
    return route;
  };
  return { calls, fetcher };
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const ORGANIZATION = {
  id: "org-1",
  name: "Casablanca Gym",
  slug: "casablanca-gym",
  phone: null,
  email: null,
  currency: "MAD",
  timezone: "Africa/Casablanca",
  status: "provisioning",
  createdAt: "2026-10-01T10:00:00.000Z",
  updatedAt: "2026-10-01T10:00:00.000Z",
};

const SITE = {
  id: "site-1",
  organizationId: "org-1",
  name: "Downtown",
  timezone: "Africa/Casablanca",
  createdAt: "2026-10-01T10:00:00.000Z",
  updatedAt: "2026-10-01T10:00:00.000Z",
};

const READY = { siteCount: 1, activeOwnerCount: 1, ready: true, missing: [] };
const NOT_READY = {
  siteCount: 0,
  activeOwnerCount: 0,
  ready: false,
  missing: ["site_required", "active_owner_required"],
};

const INVITATION = {
  id: "inv-1",
  targetEmail: "owner@example.test",
  targetRole: "owner",
  expiresAt: "2026-10-06T10:00:00.000Z",
  createdAt: "2026-10-03T10:00:00.000Z",
};

const TOKEN = "kZ7Yq3nVx0LpA9rTbWm2cHdF5jNs8QgR1uEeI4oPlZ6";

const ORG_PATH = "/v1/admin/organizations/org-1";

// ===========================================================================
// Transport
// ===========================================================================

test("the invitation token fixture matches the real GYM-27 base64url length", () => {
  assert.equal(
    TOKEN.length,
    43,
    `the fixture must match the documented 43-character base64url shape, got ${TOKEN.length}`,
  );
});

test("the transport sends a Bearer token, the server-only bypass, and no-store", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json([ORGANIZATION]),
    });
    await listAdminOrganizations({ fetcher, resolveAuth: async () => authenticated });

    const { init } = calls[0];
    assert.equal(init.headers.Authorization, `Bearer ${BEARER}`);
    assert.equal(init.headers[ADMIN_BYPASS_HEADER], BYPASS_SECRET);
    assert.equal(init.cache, "no-store");
    assert.equal(init.method, "GET");
    assert.equal(init.body, undefined);
  });
});

test("the bypass header is omitted when the secret is unset or blank", async () => {
  for (const value of [undefined, "", "   "]) {
    await withEnv(
      { NEXT_PUBLIC_API_URL: "https://api.example.test", GYMTRACK_API_PROTECTION_BYPASS_SECRET: value },
      async () => {
        const { fetcher, calls } = recorder({
          [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json([ORGANIZATION]),
        });
        await listAdminOrganizations({ fetcher, resolveAuth: async () => authenticated });
        assert.equal(calls[0].init.headers[ADMIN_BYPASS_HEADER], undefined);
        assert.equal(calls[0].init.headers.Authorization, `Bearer ${BEARER}`);
      },
    );
  }
});

test("the bypass secret never reaches a caller-visible value or error", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json({ message: "denied" }, 403),
    });
    const error = await listAdminOrganizations({
      fetcher,
      resolveAuth: async () => authenticated,
    }).then(
      () => null,
      (caught) => caught,
    );
    assert.ok(error instanceof AdminApiError);
    assert.equal(error.status, 403);
    assert.equal(error.message.includes(BYPASS_SECRET), false);
    assert.equal(JSON.stringify(error).includes(BYPASS_SECRET), false);
    assert.equal(JSON.stringify(error).includes(BEARER), false);
    assert.equal(JSON.stringify(adminApiErrorMessage(error)).includes(BYPASS_SECRET), false);
  });
});

test("the Admin adapter builds no header and no URL of its own", async () => {
  // Bearer construction, base-URL joining and the bypass header now live in the
  // canonical transport. Assert the delegation end-to-end rather than
  // re-implementing the helpers here.
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json([ORGANIZATION]),
    });
    await listAdminOrganizations({ fetcher, resolveAuth: async () => authenticated });
    const [{ url, init }] = calls;
    // Trailing slashes on the configured base collapse exactly once.
    assert.equal(url, "https://api.example.test/v1/admin/organizations");
    assert.equal(init.headers.Authorization, `Bearer ${BEARER}`);
    assert.equal(init.headers[ADMIN_BYPASS_HEADER], BYPASS_SECRET);
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers["content-type"], undefined, "a GET sends no body");
  });
});

test("an unconfigured API URL is unavailable and never reaches the fetcher", async () => {
  await withEnv({ NEXT_PUBLIC_API_URL: undefined }, async () => {
    let called = false;
    const error = await listAdminOrganizations({
      fetcher: async () => {
        called = true;
        return json([ORGANIZATION]);
      },
      resolveAuth: async () => authenticated,
    }).then(
      () => null,
      (caught) => caught,
    );
    assert.ok(error instanceof AdminApiError);
    assert.equal(error.status, 503);
    assert.equal(called, false);
  });
});

test("a missing verified token is unauthenticated and never reaches the fetcher", async () => {
  await withEnv(API_ENV, async () => {
    for (const anonymous of [
      { user: null, accessToken: null },
      { user: authenticated.user, accessToken: null },
    ]) {
      let called = false;
      const error = await listAdminOrganizations({
        fetcher: async () => {
          called = true;
          return json([ORGANIZATION]);
        },
        resolveAuth: async () => anonymous,
      }).then(
        () => null,
        (caught) => caught,
      );
      assert.ok(error instanceof AdminApiError);
      assert.equal(error.status, 401);
      assert.equal(called, false);
    }
  });
});

test("a network failure normalizes to 503 and never leaks the URL or headers", async () => {
  await withEnv(API_ENV, async () => {
    const error = await listAdminOrganizations({
      fetcher: async (url) => {
        throw new Error(`connect ECONNREFUSED ${url} ${BYPASS_SECRET}`);
      },
      resolveAuth: async () => authenticated,
    }).then(
      () => null,
      (caught) => caught,
    );
    assert.ok(error instanceof AdminApiError);
    assert.equal(error.status, 503);
    assert.equal(error.message.includes(BYPASS_SECRET), false);
    assert.equal(error.message.includes("api.example.test"), false);
  });
});

test("an unreadable success body is a contract mismatch, not empty data", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: new Response("<html>nope</html>", { status: 200 }),
    });
    const error = await listAdminOrganizations({ fetcher, resolveAuth: async () => authenticated }).then(
      () => null,
      (caught) => caught,
    );
    assert.ok(error instanceof AdminContractError);
    assert.equal(error.status, 502);
    // A 502 from the transport means an unreadable body, so the Admin is
    // told the data could not be read rather than that the service is down.
    assert.equal(
      adminApiErrorMessage(error),
      "Gymtrack returned data Admin could not read. Please try again shortly.",
    );
  });
});

test("a non-array organization payload never normalizes to an empty list", async () => {
  await withEnv(API_ENV, async () => {
    for (const payload of [null, {}, "ok", 12]) {
      const { fetcher } = recorder({
        [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json(payload),
      });
      await assert.rejects(
        () => listAdminOrganizations({ fetcher, resolveAuth: async () => authenticated }),
        AdminContractError,
      );
    }
  });
});

test("a malformed organization row fails loudly instead of being dropped", async () => {
  assert.throws(() => normalizeAdminOrganization({ ...ORGANIZATION, currency: undefined }), AdminContractError);
  assert.throws(() => normalizeAdminOrganization({ ...ORGANIZATION, status: "archived" }), AdminContractError);
  assert.throws(() => normalizeAdminOrganization({ ...ORGANIZATION, createdAt: "nope" }), AdminContractError);
  assert.throws(() => normalizeAdminOrganization(null), AdminContractError);
  assert.deepEqual(normalizeAdminOrganization(ORGANIZATION), ORGANIZATION);
});

test("Admin failures are classified on status, because Nest sends no stable code", async () => {
  await withEnv(API_ENV, async () => {
    // Nest's standard exceptions carry `{ message, error, statusCode }` and no
    // `code`. The shared transport only preserves a sanitized `code`, so for
    // Admin endpoints `code` is legitimately undefined and the HTTP status is
    // the whole classification surface. A `code` is still preserved if the API
    // ever supplies one.
    const conflict = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json(
        { message: "Organization slug already exists", error: "Conflict", statusCode: 409 },
        409,
      ),
    });
    const conflictError = await createAdminOrganization(
      { name: "Casablanca Gym", slug: "casablanca-gym" },
      { fetcher: conflict.fetcher, resolveAuth: async () => authenticated },
    ).then(
      () => null,
      (caught) => caught,
    );
    assert.equal(conflictError.status, 409);
    // The backend's message text is deliberately not echoed back to the Admin.
    assert.equal(conflictError.code, undefined);
    assert.equal(
      adminApiErrorMessage(conflictError),
      "That change conflicts with the organization's current setup. Review the readiness requirements and try again.",
    );
    assert.equal(
      adminApiErrorMessage(conflictError).includes("slug already exists"),
      false,
      "backend message prose must never reach the Admin UI",
    );

    const validation = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json(
        { message: ["name is required", "slug is required"], error: "BadRequest" },
        400,
      ),
    });
    // A payload that passes the UX checks still reaches the API, which remains
    // the authority. Its 400 status is preserved, but its message prose is not
    // echoed back: the Admin gets a fixed safe message.
    const validationError = await createAdminOrganization(
      { name: "Casablanca Gym", slug: "casablanca-gym", timezone: "Not/AZone" },
      { fetcher: validation.fetcher, resolveAuth: async () => authenticated },
    ).then(
      () => null,
      (caught) => caught,
    );
    assert.equal(validationError.status, 400);
    assert.equal(validationError.message, "The request could not be completed. Try again.");
    assert.equal(validationError.message.includes("name is required"), false);

    // An uppercase application code, if the API ever sends one, survives.
    const coded = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json(
        { code: "ORGANIZATION_SLUG_TAKEN", message: "gone" },
        409,
      ),
    });
    const codedError = await createAdminOrganization(
      { name: "Casablanca Gym", slug: "casablanca-gym" },
      { fetcher: coded.fetcher, resolveAuth: async () => authenticated },
    ).then(
      () => null,
      (caught) => caught,
    );
    assert.equal(codedError.status, 409);
    assert.equal(codedError.code, "ORGANIZATION_SLUG_TAKEN");
  });
});

test("session failure is the only 401 classification", () => {
  assert.equal(isAdminSessionFailure(new AdminApiError("x", 401)), true);
  assert.equal(isAdminSessionFailure(new AdminApiError("x", 403)), false);
  assert.equal(isAdminSessionFailure(new Error("boom")), false);
  assert.equal(
    adminApiErrorMessage(new AdminApiError("x", 401)),
    "Your session has expired. Sign in again to continue.",
  );
  assert.equal(
    adminApiErrorMessage(new AdminApiError("x", 403)),
    "Your Platform Admin access is no longer active.",
  );
  assert.equal(
    adminApiErrorMessage(new Error("boom")),
    "The request could not be completed. Try again.",
  );
});

// ===========================================================================
// Organizations
// ===========================================================================

test("a valid empty organization list loads as empty data", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json([]),
    });
    const state = await loadAdminOrganizationOverviews({
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.deepEqual(state, { kind: "loaded", overviews: [] });
    assert.equal(calls.length, 1);
  });
});

test("an organization list failure is reported as unavailable, never as empty data", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json({ message: "boom" }, 500),
    });
    const state = await loadAdminOrganizationOverviews({
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(state.kind, "unavailable");
    assert.equal("overviews" in state, false, "no fake empty list may be produced");
  });
});

test("organization paths are correctly scoped and encoded", () => {
  assert.equal(adminOrganizationPath("org-1"), "/v1/admin/organizations/org-1");
  assert.equal(adminOrganizationPath("a b/c"), "/v1/admin/organizations/a%20b%2Fc");
  assert.equal(adminSitePath("org-1", "site-2"), "/v1/admin/organizations/org-1/sites/site-2");
  assert.equal(adminSitePath("org 1", "site 2"), "/v1/admin/organizations/org%201/sites/site%202");
});

test("creating an organization posts exactly the supported fields", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json(ORGANIZATION, 201),
    });
    const created = await createAdminOrganization(
      { name: "Casablanca Gym", slug: "casablanca-gym", timezone: "Africa/Casablanca" },
      { fetcher, resolveAuth: async () => authenticated },
    );
    assert.deepEqual(created, ORGANIZATION);
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      name: "Casablanca Gym",
      slug: "casablanca-gym",
      timezone: "Africa/Casablanca",
    });
    assert.equal(calls[0].init.headers["content-type"], "application/json");
  });
});

test("create never sends currency, status, or slug on update", () => {
  const create = buildCreateOrganizationBody({
    name: "  Casablanca Gym  ",
    slug: "  casablanca-gym ",
    phone: "  ",
    email: "",
    timezone: "Africa/Casablanca",
  });
  assert.deepEqual(create, { name: "Casablanca Gym", slug: "casablanca-gym", timezone: "Africa/Casablanca" });
  assert.equal("currency" in create, false, "currency follows the backend default");
  assert.equal("status" in create, false, "lifecycle is never forced by the client");

  const update = buildUpdateOrganizationBody({ name: "New Name", phone: "", email: "" });
  assert.deepEqual(update, { name: "New Name", phone: null, email: null });
  assert.equal("slug" in update, false, "slug is immutable");
  assert.equal("status" in update, false);
});

test("UX-only shape checks catch obvious mistakes but are never the authority", () => {
  assert.throws(() => buildCreateOrganizationBody({ name: "", slug: "a" }), AdminApiError);
  assert.throws(() => buildCreateOrganizationBody({ name: "A", slug: "" }), AdminApiError);
  assert.throws(() => buildCreateOrganizationBody({ name: "A", slug: "Bad Slug" }), AdminApiError);
  assert.throws(() => buildCreateOrganizationBody({ name: "A", slug: "trailing-" }), AdminApiError);
  assert.throws(() => buildCreateOrganizationBody({ name: "x".repeat(151), slug: "ok-slug" }), AdminApiError);
  assert.throws(() => buildCreateSiteBody({ name: "" }), AdminApiError);
  assert.throws(() => buildUpdateSiteBody({}), AdminApiError);
  assert.doesNotThrow(() => buildCreateOrganizationBody({ name: "A", slug: "a-b-c-1" }));

  // A syntactically fine but semantically invalid timezone is NOT blocked here:
  // the API must be the component that rejects it.
  assert.doesNotThrow(() =>
    buildCreateOrganizationBody({
      name: "A",
      slug: "a",
      timezone: "Not/AZone",
    }),
  );
});

test("updating an organization patches the organization path only", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ORG_PATH}`]: json({ ...ORGANIZATION, name: "New Name" }),
    });
    const updated = await updateAdminOrganization(
      "org-1",
      { name: "New Name", phone: null, email: null, currency: "MAD", timezone: "Africa/Casablanca" },
      { fetcher, resolveAuth: async () => authenticated },
    );
    assert.equal(updated.name, "New Name");
    assert.equal(calls[0].url, `https://api.example.test${ORG_PATH}`);
    assert.equal(calls[0].init.method, "PATCH");
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      name: "New Name",
      phone: null,
      email: null,
      currency: "MAD",
      timezone: "Africa/Casablanca",
    });
  });
});

test("the overview composes site count, Owner state and readiness per organization", async () => {
  await withEnv(API_ENV, async () => {
    const second = {
      ...ORGANIZATION,
      id: "org-2",
      name: "Rabat Gym",
      slug: "rabat-gym",
      status: "active",
    };
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json([ORGANIZATION, second]),
      [`https://api.example.test${ORG_PATH}/sites`]: json([SITE]),
      [`https://api.example.test${ORG_PATH}/readiness`]: json(READY),
      [`https://api.example.test${ORG_PATH}/owner-invitations`]: json([]),
      "https://api.example.test/v1/admin/organizations/org-2/sites": json([]),
      "https://api.example.test/v1/admin/organizations/org-2/readiness": json(NOT_READY),
      "https://api.example.test/v1/admin/organizations/org-2/owner-invitations": json([INVITATION]),
    });

    const state = await loadAdminOrganizationOverviews({
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(state.kind, "loaded");
    const [first, other] = state.overviews;
    assert.equal(first.sites.length, 1);
    assert.equal(first.readiness.ready, true);
    assert.equal(describeAdminOwnerState(first.readiness, first.invitations).kind, "owner_ready");
    assert.equal(other.readiness.ready, false);
    assert.equal(
      describeAdminOwnerState(other.readiness, other.invitations).targetEmail,
      "owner@example.test",
    );
    assert.equal(other.partialFailureMessage, null);
    assert.equal(calls.length, 7);
  });
});

test("one organization's detail failure degrades only its own row", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json([ORGANIZATION]),
      [`https://api.example.test${ORG_PATH}/sites`]: json([SITE]),
      [`https://api.example.test${ORG_PATH}/readiness`]: json({ message: "boom" }, 500),
      [`https://api.example.test${ORG_PATH}/owner-invitations`]: json([]),
    });
    const state = await loadAdminOrganizationOverviews({
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(state.kind, "loaded");
    assert.equal(state.overviews.length, 1);
    assert.equal(state.overviews[0].readiness, null);
    assert.equal(state.overviews[0].sites.length, 1);
    assert.ok(state.overviews[0].partialFailureMessage);
  });
});

// ===========================================================================
// DEV pool exhaustion regression (EMAXCONNSESSION)
//
// Hosted DEV failed with HTTP 500 on /v1/me/context and the Admin routes:
//
//   PostgresError: (EMAXCONNSESSION) max clients reached in session mode
//   max clients are limited to pool_size: 15
//
// The Admin overview used to run 5 organizations at a time and, inside each
// worker, three concurrent detail requests. One page load could therefore emit 15
// simultaneous API requests, which on their own was enough to consume the whole
// 15-session pool. These tests pin the real in-flight bound.
// ===========================================================================

/**
 * Counts concurrent in-flight fetches and releases them only when every request
 * that is currently waiting has arrived.
 *
 * This is deterministic rather than timing-based: a request parks until the
 * gate is opened, so a test never depends on wall-clock delays or a race between
 * an artificial sleep and the scheduler. If the implementation ever widens the
 * fan-out, the extra requests still park at the same gate and the observed peak
 * is genuinely larger - there is no way for a slower implementation to hide.
 */
function concurrencyRecorder(routes) {
  const calls = [];
  let inFlight = 0;
  let peak = 0;
  let waiting = 0;
  let release = () => {};

  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const fetcher = async (url, init) => {
    calls.push({ url, init });
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    waiting += 1;
    // Wait until the fan-out has settled before replying, so every request this
    // implementation issues is observed as simultaneously in flight.
    if (waiting > 0) await gate;

    inFlight -= 1;
    waiting -= 1;
    const route = routes[url];
    if (!route) throw new Error(`unexpected outbound call: ${url}`);
    return typeof route === "function" ? route(init) : route;
  };

  return {
    calls,
    fetcher,
    /** Lets every parked request proceed at once. */
    open: () => release(),
    peak: () => peak,
  };
}

test("loadAdminOrganizationOverviews issues at most this many concurrent detail requests", async () => {
  await withEnv(API_ENV, async () => {
    // Enough organizations that the old concurrency=5 plus inner Promise.all
    // would have produced 15 simultaneous requests; the bound is now 2.
    const many = Array.from({ length: 12 }, (_, index) => ({
      ...ORGANIZATION,
      id: `org-${index + 1}`,
      slug: `gym-${index + 1}`,
    }));

    const routes = { [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json(many) };
    for (const organization of many) {
      const base = `https://api.example.test${adminOrganizationPath(organization.id)}`;
      routes[`${base}/sites`] = json([SITE]);
      routes[`${base}/readiness`] = json(READY);
      routes[`${base}/owner-invitations`] = json([]);
    }

    const recorder = concurrencyRecorder(routes);
    const pending = loadAdminOrganizationOverviews({
      fetcher: recorder.fetcher,
      resolveAuth: async () => authenticated,
    });

    // Let the composer start, then release the parked requests.
    await new Promise((resolve) => setImmediate(resolve));
    recorder.open();

    const state = await pending;
    assert.equal(state.kind, "loaded");
    assert.equal(state.overviews.length, 12, "every organization is still hydrated");

    // The load is complete and correct...
    assert.equal(state.overviews[0].sites.length, 1);
    assert.equal(state.overviews[0].readiness.ready, true);
    // ...but it never held more than the documented bound in flight. The list
    // request itself is counted too, so the detail bound is peak - 1.
    const detailRequests = recorder.calls.filter(
      ({ url }) => url !== `https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`,
    );
    assert.equal(
      detailRequests.length,
      12 * 3,
      "every detail request is still issued; nothing is skipped to save connections",
    );
    assert.ok(
      recorder.peak() <= ADMIN_OVERVIEW_MAX_INFLIGHT_REQUESTS + 1,
      `one overview load held ${recorder.peak()} requests in flight, above the bound of ` +
        `${ADMIN_OVERVIEW_MAX_INFLIGHT_REQUESTS} detail requests (+1 for the list request)`,
    );
  });
});

test("a single overview load cannot be widened back to 5 organizations x 3 requests", async () => {
  await withEnv(API_ENV, async () => {
    // A tighter, explicit statement of the incident: with concurrency 5 and an
    // inner Promise.all the peak would be 16 (1 list + 15 detail). This asserts
    // the observed peak directly against the number that caused the outage.
    const many = Array.from({ length: 8 }, (_, index) => ({
      ...ORGANIZATION,
      id: `burst-org-${index + 1}`,
      slug: `burst-${index + 1}`,
    }));

    const routes = {
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json(many),
    };
    for (const organization of many) {
      const base = `https://api.example.test${adminOrganizationPath(organization.id)}`;
      routes[`${base}/sites`] = json([]);
      routes[`${base}/readiness`] = json(NOT_READY);
      routes[`${base}/owner-invitations`] = json([]);
    }

    const recorder = concurrencyRecorder(routes);
    const pending = loadAdminOrganizationOverviews({
      fetcher: recorder.fetcher,
      resolveAuth: async () => authenticated,
    });
    await new Promise((resolve) => setImmediate(resolve));
    recorder.open();
    await pending;

    assert.ok(
      recorder.peak() < 15,
      `peak ${recorder.peak()} is still capable of exhausting the 15-session pool`,
    );
    assert.ok(
      recorder.peak() <= 3,
      `peak in-flight was ${recorder.peak()}; the overview must stay bounded to 2 detail requests`,
    );
  });
});

test("a whole-directory failure stays unavailable rather than becoming empty data", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json(
        { message: "max clients reached in session mode" },
        500,
      ),
    });
    const state = await loadAdminOrganizationOverviews({
      fetcher,
      resolveAuth: async () => authenticated,
    });
    // A pool exhaustion must stay a visible failure. Swallowing it into an empty
    // organization list is exactly the "hide the error" outcome this fix must not
    // produce.
    assert.equal(state.kind, "unavailable");
    assert.equal("overviews" in state, false);
  });
});

test("sequential subrequests still isolate a failure to its own row", async () => {
  await withEnv(API_ENV, async () => {
    const healthy = { ...ORGANIZATION, id: "healthy-org", slug: "healthy" };
    const broken = { ...ORGANIZATION, id: "broken-org", slug: "broken" };
    const healthyBase = `https://api.example.test${adminOrganizationPath(healthy.id)}`;
    const brokenBase = `https://api.example.test${adminOrganizationPath(broken.id)}`;

    const { fetcher } = recorder({
      [`https://api.example.test${ADMIN_ORGANIZATIONS_PATH}`]: json([broken, healthy]),
      // The broken row fails its *sites* call; the sequential composer must carry
      // on to readiness and invitations rather than abandoning the row.
      [`${brokenBase}/sites`]: json({ message: "boom" }, 500),
      [`${brokenBase}/readiness`]: json(NOT_READY),
      [`${brokenBase}/owner-invitations`]: json([INVITATION]),
      [`${healthyBase}/sites`]: json([SITE]),
      [`${healthyBase}/readiness`]: json(READY),
      [`${healthyBase}/owner-invitations`]: json([]),
    });

    const state = await loadAdminOrganizationOverviews({
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(state.kind, "loaded");
    assert.equal(state.overviews.length, 2);

    const [failedRow, healthyRow] = state.overviews;
    assert.equal(failedRow.organization.id, broken.id);
    assert.equal(failedRow.sites, null, "the failed field is null, not fake data");
    assert.ok(failedRow.partialFailureMessage, "the row reports its partial failure");
    // Sequential loading must not stop the row after the first failure.
    assert.equal(failedRow.readiness.ready, false, "readiness still loaded after sites failed");
    assert.equal(failedRow.invitations.length, 1, "invitations still loaded after sites failed");

    assert.equal(healthyRow.organization.id, healthy.id);
    assert.equal(healthyRow.sites.length, 1);
    assert.equal(healthyRow.readiness.ready, true);
    assert.equal(healthyRow.partialFailureMessage, null, "a healthy row is unaffected");
  });
});

test("the workspace reports not_found for a missing or malformed organization id", async () => {
  // The API rejects a non-UUID path segment with 400 "Invalid identifier" and a
  // genuinely absent organization with 404. Both mean "no such organization"
  // for a read, so both render the 404 page rather than an error.
  for (const [status, message] of [
    [404, "Organization not found"],
    [400, "Invalid identifier"],
  ]) {
    await withEnv(API_ENV, async () => {
      const missing = () => json({ message }, status);
      const { fetcher } = recorder({
        [`https://api.example.test${ORG_PATH}`]: missing,
        [`https://api.example.test${ORG_PATH}/sites`]: missing,
        [`https://api.example.test${ORG_PATH}/readiness`]: missing,
        [`https://api.example.test${ORG_PATH}/owner-invitations`]: missing,
      });
      const state = await loadAdminOrganizationWorkspace("org-1", {
        fetcher,
        resolveAuth: async () => authenticated,
      });
      assert.deepEqual(state, { kind: "not_found" });
    });
  }
});

test("the workspace reports unavailable for an infrastructure failure", async () => {
  await withEnv(API_ENV, async () => {
    const down = () => {
      throw new Error("ECONNREFUSED");
    };
    const { fetcher } = recorder({
      [`https://api.example.test${ORG_PATH}`]: json(ORGANIZATION),
      [`https://api.example.test${ORG_PATH}/sites`]: down,
      [`https://api.example.test${ORG_PATH}/readiness`]: json(READY),
      [`https://api.example.test${ORG_PATH}/owner-invitations`]: json([]),
    });
    const state = await loadAdminOrganizationWorkspace("org-1", {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(state.kind, "unavailable");
  });
});

// ===========================================================================
// Sites
// ===========================================================================

test("creating a site posts name and omits a blank timezone so the API inherits", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ORG_PATH}/sites`]: json(SITE, 201),
    });
    const site = await createAdminSite(
      "org-1",
      { name: "Downtown", timezone: "" },
      { fetcher, resolveAuth: async () => authenticated },
    );
    assert.deepEqual(site, SITE);
    assert.equal(calls[0].url, `https://api.example.test${ORG_PATH}/sites`);
    assert.deepEqual(JSON.parse(calls[0].init.body), { name: "Downtown" });
    assert.equal("timezone" in JSON.parse(calls[0].init.body), false);
  });
});

test("updating a site is scoped to the organization and the site", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ORG_PATH}/sites/site-1`]: json({ ...SITE, name: "Marina" }),
    });
    const site = await updateAdminSite(
      "org-1",
      "site-1",
      { name: "Marina", timezone: "Africa/Casablanca" },
      { fetcher, resolveAuth: async () => authenticated },
    );
    assert.equal(site.name, "Marina");
    assert.equal(calls[0].url, `https://api.example.test${ORG_PATH}/sites/site-1`);
    assert.equal(calls[0].init.method, "PATCH");
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      name: "Marina",
      timezone: "Africa/Casablanca",
    });
  });
});

test("a site from another organization cannot be addressed by the web layer", async () => {
  await withEnv(API_ENV, async () => {
    const foreign = recorder({
      [`https://api.example.test${ORG_PATH}/sites/site-from-org-2`]: json({ message: "Site not found" }, 404),
    });
    await assert.rejects(
      () =>
        updateAdminSite("org-1", "site-from-org-2", { name: "Hijack" }, {
          fetcher: foreign.fetcher,
          resolveAuth: async () => authenticated,
        }),
      (error) => error.status === 404,
    );
    assert.equal(
      foreign.calls[0].url,
      `https://api.example.test${ORG_PATH}/sites/site-from-org-2`,
      "the organization id is always part of the site path",
    );
  });
});

test("site payloads are validated, not silently coerced", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ORG_PATH}/sites`]: json([{ id: "site-1", name: "Downtown" }]),
    });
    await assert.rejects(
      () => listAdminSites("org-1", { fetcher, resolveAuth: async () => authenticated }),
      AdminContractError,
    );
  });
});

// ===========================================================================
// Lifecycle and readiness
// ===========================================================================

test("readiness is parsed and shown with its missing requirements", () => {
  assert.deepEqual(normalizeOrganizationReadiness(READY), READY);
  assert.deepEqual(normalizeOrganizationReadiness(NOT_READY), NOT_READY);
  assert.throws(() => normalizeOrganizationReadiness({ ...READY, siteCount: -1 }), AdminContractError);
  assert.throws(() => normalizeOrganizationReadiness({ ...READY, siteCount: "1" }), AdminContractError);
  assert.throws(() => normalizeOrganizationReadiness({ ...READY, ready: "true" }), AdminContractError);
  assert.throws(
    () => normalizeOrganizationReadiness({ ...READY, missing: ["billing_address"] }),
    AdminContractError,
  );

  assert.equal(describeReadinessRequirement("site_required", 0), "Add at least one site.");
  assert.equal(
    describeReadinessRequirement("active_owner_required", 0),
    "Issue an Owner invitation and have the Owner accept it.",
  );
  assert.equal(
    describeReadinessRequirement("active_owner_required", 2),
    "Exactly one active Owner is required; 2 are present.",
  );

  assert.deepEqual(describeAdminSetupState(READY), {
    ready: true,
    label: "Ready to activate",
    requirements: [],
  });
  assert.equal(describeAdminSetupState(NOT_READY).label, "2 requirements left");
  assert.equal(describeAdminSetupState({ ...NOT_READY, missing: ["site_required"] }).label, "1 requirement left");
});

test("activation is offered only when readiness is satisfied and the org is not active", async () => {
  assert.equal(canRequestAdminActivation("provisioning", READY), true);
  assert.equal(canRequestAdminActivation("suspended", READY), true);
  assert.equal(canRequestAdminActivation("provisioning", NOT_READY), false);
  assert.equal(canRequestAdminActivation("active", READY), false);

  assert.deepEqual(adminLifecycleCommands("provisioning"), ["activate"]);
  assert.deepEqual(adminLifecycleCommands("suspended"), ["activate"]);
  assert.deepEqual(adminLifecycleCommands("active"), ["suspend"]);
});

test("activating posts the activate command and returns the updated row", async () => {
  await withEnv(API_ENV, async () => {
    const activated = { ...ORGANIZATION, status: "active" };
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ORG_PATH}/activate`]: json(activated),
    });
    const result = await activateAdminOrganization("org-1", {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(result.status, "active");
    assert.equal(calls[0].url, `https://api.example.test${ORG_PATH}/activate`);
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.body, undefined, "a lifecycle command carries no body");
  });
});

test("suspending posts the suspend command", async () => {
  await withEnv(API_ENV, async () => {
    const suspended = { ...ORGANIZATION, status: "suspended" };
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ORG_PATH}/suspend`]: json(suspended),
    });
    const result = await suspendAdminOrganization("org-1", {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(result.status, "suspended");
    assert.equal(calls[0].url, `https://api.example.test${ORG_PATH}/suspend`);
  });
});

test("a lifecycle rejection maps to a fixed safe message on status alone", async () => {
  await withEnv(API_ENV, async () => {
    const conflictMessage =
      "That change conflicts with the organization's current setup. Review the readiness requirements and try again.";
    for (const [command, serverMessage] of [
      ["activate", "Organization requires exactly one active Owner"],
      ["suspend", "Only active organizations can be suspended"],
      // A wording change upstream must not change what the Admin is told.
      ["activate", "rewritten upstream prose"],
    ]) {
      const path = command === "activate" ? "activate" : "suspend";
      const { fetcher } = recorder({
        [`https://api.example.test${ORG_PATH}/${path}`]: json(
          { message: serverMessage, error: "Conflict" },
          409,
        ),
      });
      const error = await (command === "activate"
        ? activateAdminOrganization("org-1", { fetcher, resolveAuth: async () => authenticated })
        : suspendAdminOrganization("org-1", { fetcher, resolveAuth: async () => authenticated })
      ).then(
        () => null,
        (caught) => caught,
      );
      assert.equal(error.status, 409);
      assert.equal(adminApiErrorMessage(error), conflictMessage);
      assert.equal(adminApiErrorMessage(error).includes(serverMessage), false);
    }
  });
});

test("readiness is read from the organization path", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ORG_PATH}/readiness`]: json(READY),
    });
    assert.deepEqual(
      await getAdminOrganizationReadiness("org-1", { fetcher, resolveAuth: async () => authenticated }),
      READY,
    );
    assert.equal(calls[0].url, `https://api.example.test${ORG_PATH}/readiness`);
  });
});

// ===========================================================================
// Invitations
// ===========================================================================

test("issuing an invitation posts exactly {email} and surfaces the one-time token", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ORG_PATH}/owner-invitations`]: json({ ...INVITATION, token: TOKEN }, 201),
    });
    const invitation = await issueOwnerInvitation("org-1", "  owner@example.test  ", {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(invitation.token, TOKEN);
    assert.deepEqual(JSON.parse(calls[0].init.body), { email: "owner@example.test" });
    assert.deepEqual(Object.keys(JSON.parse(calls[0].init.body)), ["email"]);
    assert.equal(calls[0].init.method, "POST");
  });
});

test("the invitation body accepts nothing but a non-empty email", () => {
  assert.deepEqual(buildOwnerInvitationBody("owner@example.test"), { email: "owner@example.test" });
  assert.throws(() => buildOwnerInvitationBody("   "), AdminApiError);
});

test("issuing a replacement uses the same endpoint and is not a separate code path", async () => {
  await withEnv(API_ENV, async () => {
    const first = recorder({
      [`https://api.example.test${ORG_PATH}/owner-invitations`]: json({ ...INVITATION, token: TOKEN }, 201),
    });
    const second = recorder({
      [`https://api.example.test${ORG_PATH}/owner-invitations`]: json({ ...INVITATION, id: "inv-2", token: TOKEN }, 201),
    });
    await issueOwnerInvitation("org-1", "first@example.test", {
      fetcher: first.fetcher,
      resolveAuth: async () => authenticated,
    });
    const replaced = await issueOwnerInvitation("org-1", "second@example.test", {
      fetcher: second.fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(first.calls[0].url, second.calls[0].url);
    assert.equal(replaced.id, "inv-2");
  });
});

test("revoking posts to the top-level invitation path with the invitation id only", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      "https://api.example.test/v1/admin/owner-invitations/inv-1/revoke": json({ id: "inv-1" }),
    });
    await revokeOwnerInvitation("inv-1", { fetcher, resolveAuth: async () => authenticated });
    assert.equal(calls[0].url, "https://api.example.test/v1/admin/owner-invitations/inv-1/revoke");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.body, undefined);
  });
});

test("an invitation rejection never carries the raw token or the bypass secret", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ORG_PATH}/owner-invitations`]: json(
        { message: "Organization already has an active Owner", error: "Conflict" },
        409,
      ),
    });
    const error = await issueOwnerInvitation("org-1", "owner@example.test", {
      fetcher,
      resolveAuth: async () => authenticated,
    }).then(
      () => null,
      (caught) => caught,
    );
    assert.equal(error.status, 409);
    assert.equal(
      adminApiErrorMessage(error),
      "That change conflicts with the organization's current setup. Review the readiness requirements and try again.",
    );
    assert.equal(
      adminApiErrorMessage(error).includes("active Owner"),
      false,
      "backend message prose must never reach the Admin UI",
    );
    assert.equal(JSON.stringify(error).includes(BYPASS_SECRET), false);
    assert.equal(JSON.stringify(error).includes(BEARER), false);
  });
});

test("the issued invitation is validated: no token, no query token, no injection", () => {
  const created = normalizeCreatedOwnerInvitation({ ...INVITATION, token: TOKEN });
  assert.equal(created.token, TOKEN);
  assert.equal(created.targetRole, "owner");

  assert.throws(() => normalizeCreatedOwnerInvitation(INVITATION), AdminContractError);
  assert.throws(
    () => normalizeCreatedOwnerInvitation({ ...INVITATION, token: "abc?admin=1" }),
    AdminContractError,
  );
  assert.throws(
    () => normalizeCreatedOwnerInvitation({ ...INVITATION, token: "abc#frag" }),
    AdminContractError,
  );
  assert.throws(
    () => normalizeCreatedOwnerInvitation({ ...INVITATION, token: "" }),
    AdminContractError,
  );
});

test("a pending invitation listing carries no token field, even if the API sent one", () => {
  const invitations = normalizeOwnerInvitations([{ ...INVITATION, token: TOKEN }]);
  assert.deepEqual(invitations, [INVITATION]);
  assert.equal("token" in invitations[0], false, "only issuance ever returns a raw token");
  assert.throws(() => normalizeOwnerInvitations({}), AdminContractError);
});

// ===========================================================================
// Presentation
// ===========================================================================

test("lifecycle, site count and Owner state are presented from API facts only", () => {
  assert.equal(formatAdminLifecycleStatus("provisioning"), "Provisioning");
  assert.equal(formatAdminLifecycleStatus("active"), "Active");
  assert.equal(formatAdminLifecycleStatus("suspended"), "Suspended");

  assert.equal(describeAdminSiteState(0), "0 sites");
  assert.equal(describeAdminSiteState(1), "1 site");
  assert.equal(describeAdminSiteState(4), "4 sites");

  assert.deepEqual(describeAdminOwnerState(READY, []), { kind: "owner_ready", label: "Owner active" });
  assert.deepEqual(describeAdminOwnerState(NOT_READY, []), { kind: "no_owner", label: "No Owner yet" });
  assert.deepEqual(describeAdminOwnerState(NOT_READY, [INVITATION]), {
    kind: "invitation_pending",
    label: "Invitation pending",
    targetEmail: "owner@example.test",
  });
  const multiple = describeAdminOwnerState(
    { ...READY, activeOwnerCount: 2, ready: false, missing: ["active_owner_required"] },
    [],
  );
  assert.equal(multiple.kind, "owner_multiple");
});

// ===========================================================================
// Application review (GYM-77)
// ===========================================================================

const APPLICATION = {
  id: "app-1",
  fullName: "Salma El Amrani",
  email: "salma@example.ma",
  phone: "+212612345678",
  gymName: "Atlas Gym",
  status: "pending",
  decisionVersion: 0,
  submittedAt: "2026-10-19T10:00:00.000Z",
  updatedAt: "2026-10-19T10:00:00.000Z",
  decidedAt: null,
  decidedByAuthUserId: null,
};

test("the application queue is a page with the real total", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_APPLICATIONS_PATH}?status=pending&limit=25&offset=0`]: json({
        applications: [APPLICATION],
        total: 42,
      }),
    });
    const page = await listAdminApplications("pending", 25, 0, {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(page.total, 42);
    assert.equal(page.applications.length, 1);
    assert.equal(page.applications[0].fullName, "Salma El Amrani");
    assert.equal(calls[0].init.method, "GET");
  });
});

test("an application page without a total is a contract failure, not an empty queue", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ADMIN_APPLICATIONS_PATH}?status=pending&limit=25&offset=0`]: json({
        applications: [APPLICATION],
      }),
    });
    await assert.rejects(
      listAdminApplications("pending", 25, 0, { fetcher, resolveAuth: async () => authenticated }),
      AdminContractError,
    );
  });
});

test("an application answer that carries a technical receipt field is refused", async () => {
  for (const forbidden of ["idempotencyKeyHash", "requestFingerprint"]) {
    assert.throws(
      () => normalizeAdminApplication({ ...APPLICATION, [forbidden]: "a".repeat(64) }),
      AdminContractError,
    );
  }
});

test("a rejection always sends the expected decision version", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_APPLICATIONS_PATH}/app-1/reject`]: json({
        ...APPLICATION,
        status: "rejected",
        decisionVersion: 1,
      }),
    });
    const decided = await rejectAdminApplication("app-1", 0, {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(decided.status, "rejected");
    assert.equal(decided.decisionVersion, 1);
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].init.body), { decisionVersion: 0 });
  });
});

test("a missing application is a 404 and never an empty application", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ADMIN_APPLICATIONS_PATH}/app-1`]: json({ message: "not found" }, 404),
    });
    const error = await getAdminApplication("app-1", {
      fetcher,
      resolveAuth: async () => authenticated,
    }).then(
      () => null,
      (caught) => caught,
    );
    assert.ok(error instanceof AdminApiError);
    assert.equal(error.status, 404);
  });
});

// ===========================================================================
// Approval and provisioning (GYM-78)
// ===========================================================================

const PROVISIONING = {
  operationId: "op-1",
  status: "finalized",
  stage: "finalized",
  attempt: 1,
  fence: 1,
  leaseExpiresAt: null,
  organizationId: "org-9",
  ownerCreated: true,
  siteCount: 0,
  failureCode: null,
  retryable: false,
  onboardingDelivery: null,
  updatedAt: "2026-10-20T09:00:01.000Z",
};

const APPROVAL_CODES = [
  "APPLICATION_DECISION_STALE",
  "APPLICATION_ALREADY_DECIDED",
  "APPROVAL_IN_PROGRESS",
  "APPROVAL_RECONCILIATION_REQUIRED",
  "APPROVAL_HELD",
];

test("the approve body is exactly the expected decision version", () => {
  assert.deepEqual(buildApproveApplicationBody(0), { decisionVersion: 0 });
  assert.deepEqual(buildApproveApplicationBody(3), { decisionVersion: 3 });
  for (const invalid of [-1, 1.5, Number.NaN, "0", null, undefined]) {
    assert.throws(() => buildApproveApplicationBody(invalid), AdminApiError);
  }
});

test("the approval paths derive from the application family and encode the id", () => {
  assert.equal(
    adminApplicationApprovePath("app-1"),
    `${ADMIN_APPLICATIONS_PATH}/app-1/approve`,
  );
  assert.equal(
    adminApplicationProvisioningPath("app-1"),
    `${ADMIN_APPLICATIONS_PATH}/app-1/provisioning`,
  );
  assert.equal(
    adminApplicationRetryPath("app-1"),
    `${ADMIN_APPLICATIONS_PATH}/app-1/provisioning/retry`,
  );
  assert.ok(adminApplicationApprovePath("a/b").includes("a%2Fb"));
});

test("an approval sends the decision version and nothing else", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_APPLICATIONS_PATH}/app-1/approve`]: json({
        application: { ...APPLICATION, status: "approved", decisionVersion: 1 },
        provisioning: PROVISIONING,
      }),
    });
    const view = await approveAdminApplication("app-1", 0, {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(view.provisioning?.status, "finalized");
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].init.body), { decisionVersion: 0 });
  });
});

test("a provisioning read never calls the provider and reports the recorded state", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_APPLICATIONS_PATH}/app-1/provisioning`]: json({
        application: { ...APPLICATION, status: "approved", decisionVersion: 1 },
        provisioning: PROVISIONING,
      }),
    });
    const view = await getAdminApplicationProvisioning("app-1", {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(view.provisioning?.ownerCreated, true);
    assert.equal(view.provisioning?.siteCount, 0);
    assert.equal(calls[0].init.method, "GET");
  });
});

test("an application without an operation has no provisioning state at all", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ADMIN_APPLICATIONS_PATH}/app-1/provisioning`]: json({
        application: APPLICATION,
        provisioning: null,
      }),
    });
    const view = await getAdminApplicationProvisioning("app-1", {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(view.provisioning, null);
  });
});

test("the retry is one explicit call to the retry route", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_APPLICATIONS_PATH}/app-1/provisioning/retry`]: json({
        application: { ...APPLICATION, status: "approved", decisionVersion: 1 },
        provisioning: PROVISIONING,
      }),
    });
    await retryAdminApplicationProvisioning("app-1", {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.method, "POST");
  });
});

test("a replayed approval never retries the provisioning", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher, calls } = recorder({
      [`https://api.example.test${ADMIN_APPLICATIONS_PATH}/app-1/approve`]: json({
        application: { ...APPLICATION, status: "approved", decisionVersion: 1 },
        provisioning: PROVISIONING,
      }),
    });
    await approveAdminApplication("app-1", 0, {
      fetcher,
      resolveAuth: async () => authenticated,
    });
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].url.includes("retry"));
  });
});

test("an approval conflict is classified by its code and never by prose", async () => {
  await withEnv(API_ENV, async () => {
    for (const code of APPROVAL_CODES) {
      const { fetcher } = recorder({
        [`https://api.example.test${ADMIN_APPLICATIONS_PATH}/app-1/provisioning/retry`]: json(
          { statusCode: 409, code, message: "the same sentence for every reason" },
          409,
        ),
      });
      const error = await retryAdminApplicationProvisioning("app-1", {
        fetcher,
        resolveAuth: async () => authenticated,
      }).then(
        () => null,
        (caught) => caught,
      );
      assert.ok(error instanceof AdminApprovalConflictError);
      assert.equal(error.reason, code);
      assert.equal(error.status, 409);
      // The backend prose never reaches the message.
      assert.ok(!error.message.includes("the same sentence"));
    }
  });
});

test("a conflict without an approval code keeps the lifecycle behaviour", async () => {
  await withEnv(API_ENV, async () => {
    const { fetcher } = recorder({
      [`https://api.example.test${ADMIN_APPLICATIONS_PATH}/app-1/provisioning/retry`]: json(
        { statusCode: 409, message: "conflicts with the organization's current setup" },
        409,
      ),
    });
    const error = await retryAdminApplicationProvisioning("app-1", {
      fetcher,
      resolveAuth: async () => authenticated,
    }).then(
      () => null,
      (caught) => caught,
    );
    assert.ok(error instanceof AdminApiError);
    assert.ok(!(error instanceof AdminApprovalConflictError));
    assert.equal(
      adminApiErrorMessage(error),
      "That change conflicts with the organization's current setup. Review the readiness requirements and try again.",
    );
  });
});

test("the approval keeps 400, 401, 403, 404 and 503 apart", async () => {
  await withEnv(API_ENV, async () => {
    const cases = [
      [400, "Invalid request body"],
      [401, "unauthenticated"],
      [403, "Platform Admin access required"],
      [404, "Application not found"],
      [503, "Auth administration is unavailable"],
    ];
    for (const [status, message] of cases) {
      const { fetcher } = recorder({
        [`https://api.example.test${ADMIN_APPLICATIONS_PATH}/app-1/approve`]: json(
          { statusCode: status, message },
          status,
        ),
      });
      const error = await approveAdminApplication("app-1", 0, {
        fetcher,
        resolveAuth: async () => authenticated,
      }).then(
        () => null,
        (caught) => caught,
      );
      assert.ok(error instanceof AdminApiError);
      assert.equal(error.status, status);
      if (status === 401) assert.equal(isAdminSessionFailure(error), true);
      if (status === 403) assert.equal(isAdminSessionFailure(error), false);
    }
  });
});

test("the provisioning state never carries a credential, a receipt or a principal id", () => {
  for (const forbidden of [
    "password",
    "temporaryPassword",
    "credential",
    "token",
    "idempotencyKeyHash",
    "requestFingerprint",
    "operationFingerprint",
    "authUserId",
    "principalId",
    "reservedPrincipalId",
    "membershipId",
    "fullName",
    "email",
    "phone",
    "gymName",
  ]) {
    assert.throws(
      () => normalizeAdminProvisioningState({ ...PROVISIONING, [forbidden]: "x" }),
      AdminContractError,
    );
  }
});

test("the provisioning state accepts the whole persisted vocabulary", () => {
  for (const status of [
    "claimed",
    "auth_pending",
    "finalized",
    "failed",
    "reconciliation_required",
    "held",
  ]) {
    for (const stage of [
      "claimed",
      "principal_created",
      "finalized",
      "organization_created",
      "owner_created",
    ]) {
      const state = normalizeAdminProvisioningState({ ...PROVISIONING, status, stage });
      assert.equal(state.status, status);
      assert.equal(state.stage, stage);
    }
  }
  assert.throws(
    () => normalizeAdminProvisioningState({ ...PROVISIONING, status: "unknown" }),
    AdminContractError,
  );
  assert.throws(
    () => normalizeAdminProvisioningState({ ...PROVISIONING, stage: "unknown" }),
    AdminContractError,
  );
  assert.throws(
    () => normalizeAdminProvisioningState({ ...PROVISIONING, attempt: -1 }),
    AdminContractError,
  );
  assert.throws(
    () => normalizeAdminProvisioningState({ ...PROVISIONING, siteCount: 1.5 }),
    AdminContractError,
  );
  assert.throws(
    () => normalizeAdminProvisioningState({ ...PROVISIONING, retryable: "yes" }),
    AdminContractError,
  );
  assert.throws(
    () => normalizeAdminProvisioningState({ ...PROVISIONING, updatedAt: "not a date" }),
    AdminContractError,
  );
});

test("a malformed approval body is a contract failure", () => {
  assert.throws(
    () => normalizeAdminApprovalView({ application: APPLICATION }),
    AdminContractError,
  );
  assert.throws(
    () => normalizeAdminApprovalView({ application: APPLICATION, provisioning: "none" }),
    AdminContractError,
  );
});
