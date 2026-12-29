import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { createCustomerApiRequester, isCurrentCustomerApiResult, requestCustomerApi } from "./customer-api.ts";

const API_URL = "https://api.example.test";
const USER_ID = "00000000-0000-4000-8000-000000000010";
const ORG_A = "00000000-0000-4000-8000-000000000001";
const ORG_B = "00000000-0000-4000-8000-000000000002";
const TOKEN_A = "verified-token-a";

async function withApiEnv(fn, bypass) {
  const previousUrl = process.env.NEXT_PUBLIC_API_URL;
  const previousBypass = process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  process.env.NEXT_PUBLIC_API_URL = API_URL;
  if (bypass === undefined) delete process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  else process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET = bypass;
  try {
    return await fn();
  } finally {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previousUrl;
    if (previousBypass === undefined) delete process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
    else process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET = previousBypass;
  }
}

const auth = {
  user: { id: USER_ID, email: "owner@example.test" },
  accessToken: TOKEN_A,
};

function context(organizations = [
  { id: ORG_A, name: "A", role: "owner", status: "active", sites: [] },
  { id: ORG_B, name: "B", role: "manager", status: "suspended", sites: [] },
]) {
  return Response.json({
    user: { id: USER_ID, email: "owner@example.test" },
    organizations,
    platformAdmin: false,
  });
}

function customerResponse(body = { items: [] }, status = 200) {
  return Response.json(body, { status });
}

test("uses one verified auth snapshot for fresh context proof and exact customer headers", async () => {
  await withApiEnv(async () => {
    let authResolutions = 0;
    const requests = [];
    const result = await requestCustomerApi({
      path: "/members",
      organizationId: ORG_B.toUpperCase(),
      requestGeneration: 7,
      validateResponse: (value) => {
        if (typeof value !== "object" || value === null || !Array.isArray(value.items)) throw new Error("shape");
        return value;
      },
    }, {
      resolveAuth: async () => {
        authResolutions += 1;
        return auth;
      },
      fetcher: async (url, init) => {
        requests.push({ url, init });
        return url.endsWith("/v1/me/context") ? context() : customerResponse({ items: [] });
      },
    });

    assert.equal(result.ok, true);
    assert.equal(authResolutions, 1);
    assert.equal(requests.length, 2);
    const contextRequest = requests.find(({ url }) => url.endsWith("/v1/me/context"));
    const resourceRequest = requests.find(({ url }) => url === `${API_URL}/members`);
    assert.ok(contextRequest);
    assert.ok(resourceRequest);
    assert.deepEqual(contextRequest.init.headers, { Authorization: `Bearer ${TOKEN_A}` });
    assert.deepEqual(resourceRequest.init.headers, {
      Authorization: `Bearer ${TOKEN_A}`,
      "x-organization-id": ORG_B,
      "x-gymtrack-workspace": "selected",
    });
    assert.equal(resourceRequest.init.cache, "no-store");
    assert.equal(resourceRequest.init.signal instanceof AbortSignal, true);
    if (result.ok) {
      assert.equal(result.organizationId, ORG_B);
      assert.deepEqual(result.organization, {
        id: ORG_B,
        name: "B",
        role: "manager",
        status: "suspended",
        sites: [],
        cashPinRequired: false,
        hasCashPin: false,
      });
      assert.equal(result.correlationKey, `${USER_ID}:${ORG_B}`);
      assert.equal(result.requestGeneration, 7);
    }
  });
});

test("a validated read dispatches its resource alongside the context proof", async () => {
  await withApiEnv(async () => {
    let contextGate;
    let resourceStarted = false;
    const gate = new Promise((resolve) => { contextGate = resolve; });
    const fetcher = async (url) => {
      if (url.endsWith("/v1/me/context")) {
        await gate;
        return context();
      }
      resourceStarted = true;
      return customerResponse({ items: ["member"] });
    };
    const pending = requestCustomerApi({
      path: "/members",
      organizationId: ORG_A,
      validateResponse: (value) => value,
    }, { resolveAuth: async () => auth, fetcher });

    await setImmediate();
    const dispatchedBeforeContext = resourceStarted;
    contextGate();
    const result = await pending;
    assert.equal(dispatchedBeforeContext, true, "resource dispatch waited for context");
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.data, { items: ["member"] });
  });
});

test("a mutation verifies context before dispatching the write", async () => {
  await withApiEnv(async () => {
    let contextStarted;
    let releaseContext;
    const started = new Promise((resolve) => { contextStarted = resolve; });
    const gate = new Promise((resolve) => { releaseContext = resolve; });
    let writeCalls = 0;
    const fetcher = async (url) => {
      if (url.endsWith("/v1/me/context")) {
        contextStarted();
        await gate;
        return context();
      }
      writeCalls += 1;
      return customerResponse({ id: "created" });
    };
    const pending = requestCustomerApi({
      path: "/members",
      method: "POST",
      body: { firstName: "A" },
      organizationId: ORG_A,
      validateResponse: (value) => value,
    }, { resolveAuth: async () => auth, fetcher });

    await started;
    assert.equal(writeCalls, 0, "a write never races its context proof");
    releaseContext();
    const result = await pending;
    assert.equal(result.ok, true);
    assert.equal(writeCalls, 1);
  });
});

test("mutations stop before dispatch when organization access is missing or denied", async () => {
  await withApiEnv(async () => {
    const missingOrganization = "00000000-0000-4000-8000-000000000012";
    const scenarios = [
      {
        name: "organization missing from fresh context",
        organizationId: missingOrganization,
        expectedFailure: "forbidden",
      },
      {
        name: "feature authorization returns false",
        organizationId: ORG_A,
        authorizeOrganization: () => false,
        expectedFailure: "forbidden",
      },
      {
        name: "feature authorization throws",
        organizationId: ORG_A,
        authorizeOrganization: () => { throw new Error("callback detail"); },
        expectedFailure: "unavailable",
      },
    ];

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const scenario of scenarios) {
        let resourceCalls = 0;
        const result = await requestCustomerApi({
          path: "/members",
          method,
          body: { firstName: "A" },
          organizationId: scenario.organizationId,
          validateResponse: (value) => value,
          ...(scenario.authorizeOrganization
            ? { authorizeOrganization: scenario.authorizeOrganization }
            : {}),
        }, {
          resolveAuth: async () => auth,
          fetcher: async (url) => {
            if (url.endsWith("/v1/me/context")) return context();
            resourceCalls += 1;
            return customerResponse();
          },
        });

        const label = `${method} ${scenario.name}`;
        assert.equal(resourceCalls, 0, label);
        assert.equal(result.ok, false, label);
        if (!result.ok) {
          assert.equal(result.failure, scenario.expectedFailure, label);
          assert.equal(result.mutationOutcome, "not-dispatched", label);
          assert.equal(JSON.stringify(result).includes("callback detail"), false, label);
        }
      }
    }
  });
});

test("a successful mutation verifies context and organization before its write", async () => {
  await withApiEnv(async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const events = [];
      let contextStarted;
      let releaseContext;
      const started = new Promise((resolve) => { contextStarted = resolve; });
      const gate = new Promise((resolve) => { releaseContext = resolve; });
      const pending = requestCustomerApi({
        path: "/members/00000000-0000-4000-8000-000000000011",
        method,
        body: { firstName: "Updated" },
        organizationId: ORG_A,
        validateResponse: (value) => value,
        authorizeOrganization: (organization) => organization.id === ORG_A,
      }, {
        resolveAuth: async () => auth,
        fetcher: async (url, init) => {
          if (url.endsWith("/v1/me/context")) {
            events.push("context:start");
            contextStarted();
            await gate;
            events.push("context:end");
            return context();
          }
          events.push("write");
          assert.equal(init.headers["x-organization-id"], ORG_A);
          return customerResponse({ id: "updated" });
        },
      });

      await started;
      assert.deepEqual(events, ["context:start"], method);
      releaseContext();
      const result = await pending;
      assert.equal(result.ok, true, method);
      assert.deepEqual(events, ["context:start", "context:end", "write"], method);
      if (result.ok) {
        assert.deepEqual(result.data, { id: "updated" });
        assert.equal(result.organizationId, ORG_A);
      }
    }
  });
});

test("forwards only a validated stable idempotency key for staff creation", async () => {
  await withApiEnv(async () => {
    const requests = [];
    const result = await requestCustomerApi({
      path: "/staff",
      method: "POST",
      organizationId: ORG_A,
      idempotencyKey: "stable-staff-operation-001",
      body: { displayName: "Amina", email: "amina@example.test", customRoleId: ORG_B, siteIds: [] },
      validateResponse: (value) => value,
      authorizeOrganization: (organization) => organization.role === "owner",
    }, {
      resolveAuth: async () => auth,
      fetcher: async (url, init) => {
        requests.push({ url, init });
        return url.endsWith("/v1/me/context")
          ? context()
          : customerResponse({ operationId: ORG_B, status: "provisioned" });
      },
    });
    assert.equal(result.ok, true);
    assert.equal(requests[1].init.headers["idempotency-key"], "stable-staff-operation-001");
    assert.deepEqual(JSON.parse(requests[1].init.body), {
      displayName: "Amina", email: "amina@example.test", customRoleId: ORG_B, siteIds: [],
    });
  });
});

test("request-local requester reduces context reads from four to three and six to four", async () => {
  await withApiEnv(async () => {
    const requests = [];
    const fetcher = async (url, init) => {
      requests.push({ url, init });
      return url.endsWith("/v1/me/context") ? context() : customerResponse();
    };
    const makeRequest = (path) => ({ path, organizationId: ORG_A, validateResponse: (value) => value });

    await Promise.all([
      requestCustomerApi(makeRequest("/members"), { resolveAuth: async () => auth, fetcher }),
      requestCustomerApi(makeRequest("/membership-plans"), { resolveAuth: async () => auth, fetcher }),
    ]);
    assert.equal(requests.length, 4, "two independent resource reads verify context independently");

    requests.length = 0;
    await requestCustomerApi(makeRequest("/memberships/00000000-0000-4000-8000-000000000012"), { resolveAuth: async () => auth, fetcher });
    await Promise.all([
      requestCustomerApi(makeRequest("/members/00000000-0000-4000-8000-000000000011"), { resolveAuth: async () => auth, fetcher }),
      requestCustomerApi(makeRequest("/membership-plans/00000000-0000-4000-8000-000000000013"), { resolveAuth: async () => auth, fetcher }),
    ]);
    assert.equal(requests.length, 6, "three independent detail lookups verify context independently");

    requests.length = 0;
    const request = createCustomerApiRequester({ resolveAuth: async () => auth, fetcher });
    const [members, plans] = await Promise.all([
      request(makeRequest("/members")),
      request(makeRequest("/membership-plans")),
    ]);
    assert.equal(members.ok, true);
    assert.equal(plans.ok, true);
    assert.equal(requests.length, 3, "concurrent reads share one in-flight context verification");
    assert.equal(requests.filter(({ url }) => url.endsWith("/v1/me/context")).length, 1);

    requests.length = 0;
    const detailRequest = createCustomerApiRequester({ resolveAuth: async () => auth, fetcher });
    const details = await Promise.all([
      detailRequest(makeRequest("/members/00000000-0000-4000-8000-000000000011")),
      detailRequest(makeRequest("/memberships/00000000-0000-4000-8000-000000000012")),
      detailRequest(makeRequest("/membership-plans/00000000-0000-4000-8000-000000000013")),
    ]);
    assert.equal(details.every((result) => result.ok), true);
    assert.equal(requests.length, 4, "three resource reads share one verified context");
    assert.equal(requests.filter(({ url }) => url.endsWith("/v1/me/context")).length, 1);
  });
});

test("selection and parallel resource reads share context, while a new invocation rechecks it", async () => {
  await withApiEnv(async () => {
    let contextCalls = 0;
    const fetcher = async (url) => {
      if (url.endsWith("/v1/me/context")) {
        contextCalls += 1;
        return context();
      }
      return customerResponse();
    };
    const makeRequester = () => createCustomerApiRequester({ resolveAuth: async () => auth, fetcher });
    const request = makeRequester();
    const resource = { path: "/members", organizationId: ORG_A, validateResponse: (value) => value };
    const [selection, first, second] = await Promise.all([request.getContext(), request(resource), request(resource)]);
    assert.equal(selection.ok, true);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(contextCalls, 1);
    await makeRequester().getContext();
    assert.equal(contextCalls, 2);
  });
});

test("a new requester observes revoked organization access", async () => {
  await withApiEnv(async () => {
    let permitted = true;
    let contextCalls = 0;
    let customerCalls = 0;
    const fetcher = async (url) => {
      if (url.endsWith("/v1/me/context")) {
        contextCalls += 1;
        return context(permitted
          ? [{ id: ORG_A, name: "A", role: "owner", status: "active", sites: [] }, { id: ORG_B, name: "B", role: "manager", status: "active", sites: [] }]
          : [{ id: ORG_A, name: "A", role: "owner", status: "active", sites: [] }]);
      }
      customerCalls += 1;
      return customerResponse();
    };
    const makeRequester = () => createCustomerApiRequester({ resolveAuth: async () => auth, fetcher });
    const request = { path: "/members", organizationId: ORG_B, validateResponse: (value) => value };

    assert.equal((await makeRequester()(request)).ok, true);
    permitted = false;
    const revoked = await makeRequester()(request);
    assert.deepEqual(revoked, { ok: false, failure: "forbidden", requestGeneration: undefined });
    assert.equal(contextCalls, 2, "each page/action invocation verifies its own current context");
    assert.equal(customerCalls, 2, "the read is dispatched with the context and its payload is discarded");
  });
});

test("separate requesters keep identity and bearer token snapshots isolated", async () => {
  await withApiEnv(async () => {
    const otherUserId = "00000000-0000-4000-8000-000000000099";
    const seen = [];
    const fetcher = async (url, init) => {
      seen.push({ url, authorization: init.headers.Authorization });
      const isOther = init.headers.Authorization === "Bearer verified-token-b";
      return url.endsWith("/v1/me/context")
        ? Response.json({
            user: { id: isOther ? otherUserId : USER_ID, email: "owner@example.test" },
            organizations: [{ id: ORG_A, name: "A", role: "owner", status: "active", sites: [] }],
            platformAdmin: false,
          })
        : customerResponse();
    };
    const request = { path: "/members", organizationId: ORG_A, validateResponse: (value) => value };
    const first = await createCustomerApiRequester({ resolveAuth: async () => auth, fetcher })(request);
    const second = await createCustomerApiRequester({
      resolveAuth: async () => ({ user: { id: otherUserId, email: "other@example.test" }, accessToken: "verified-token-b" }),
      fetcher,
    })(request);

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (first.ok && second.ok) {
      assert.equal(first.identityId, USER_ID);
      assert.equal(second.identityId, otherUserId);
    }
    assert.deepEqual(seen.map((call) => call.authorization), [
      `Bearer ${TOKEN_A}`, `Bearer ${TOKEN_A}`, "Bearer verified-token-b", "Bearer verified-token-b",
    ]);
  });
});

test("factory rejects malformed identity and timezone proof before resource dispatch", async () => {
  await withApiEnv(async () => {
    for (const [malformed, expectedFailure] of [
      [Response.json({ user: { id: "00000000-0000-4000-8000-000000000099", email: "owner@example.test" }, organizations: [{ id: ORG_A, name: "A", role: "owner", status: "active", sites: [] }], platformAdmin: false }), "unavailable"],
      [Response.json({ user: { id: USER_ID, email: "owner@example.test" }, organizations: [{ id: ORG_A, name: "A", role: "owner", status: "active", sites: [{ id: "00000000-0000-4000-8000-000000000021", name: "A", timezone: "+02:00" }] }], platformAdmin: false }), "unavailable"],
    ]) {
      let contextCalls = 0;
      let resourceCalls = 0;
      const request = createCustomerApiRequester({
        resolveAuth: async () => auth,
        fetcher: async (url) => {
          if (url.endsWith("/v1/me/context")) {
            contextCalls += 1;
            return malformed;
          }
          resourceCalls += 1;
          return customerResponse();
        },
      });
      const [first, second] = await Promise.all([
        request({ path: "/members", organizationId: ORG_A, validateResponse: (value) => value }),
        request({ path: "/membership-plans", organizationId: ORG_A, validateResponse: (value) => value }),
      ]);
      assert.equal(first.ok, false);
      assert.equal(second.ok, false);
      if (!first.ok) assert.equal(first.failure, expectedFailure);
      if (!second.ok) assert.equal(second.failure, expectedFailure);
      assert.equal(contextCalls, 1);
      assert.equal(resourceCalls, 2, "read-only resources may race the context, but their payloads are never returned");
    }
  });
});

test("adds only the server protection bypass when configured", async () => {
  await withApiEnv(async () => {
    const result = await requestCustomerApi({
      path: "/membership-plans",
      organizationId: ORG_A,
      validateResponse: (value) => value,
    }, {
      resolveAuth: async () => auth,
      fetcher: async (url, init) => {
        if (url.endsWith("/v1/me/context")) return context();
        assert.deepEqual(init.headers, {
          Authorization: `Bearer ${TOKEN_A}`,
          "x-vercel-protection-bypass": "server-only-bypass",
          "x-organization-id": ORG_A,
          "x-gymtrack-workspace": "selected",
        });
        return customerResponse({ price: "300.00", currency: "MAD", endDate: "2026-12-31" });
      },
    });
    assert.equal(result.ok, true);
  }, "server-only-bypass");
});

test("customer adapter rejects context, Admin, and external paths before dispatch", async () => {
  await withApiEnv(async () => {
    let fetchCalls = 0;
    for (const path of [
      "/v1/me/context",
      "/admin/organizations",
      "https://other.example/members",
      "//other.example/members",
      "/members/../admin/organizations",
      "/members/%2e%2e/admin/organizations",
      "/members/%252e%252e/admin/organizations",
      "/members\\..\\admin\\organizations",
      "/members/%2f..%2fadmin/organizations",
    ]) {
      const result = await requestCustomerApi({
        path,
        organizationId: ORG_A,
        validateResponse: (value) => value,
      }, {
        resolveAuth: async () => auth,
        fetcher: async () => {
          fetchCalls += 1;
          return context();
        },
      });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.failure, "validation");
    }
    assert.equal(fetchCalls, 0);
  });
});

test("the role directory paths reach the API through the reviewed transport", async () => {
  await withApiEnv(async () => {
    const requests = [];
    const ownerContext = [{
      id: ORG_A,
      name: "A",
      role: "owner",
      status: "active",
      sites: [],
    }];
    const fetcher = async (url, init) => {
      requests.push({ url, init });
      if (url.endsWith("/v1/me/context")) return context(ownerContext);
      return Response.json({ catalogVersion: 1, items: [] });
    };

    for (const path of [
      "/history?limit=25",
      "/staff-roles",
      "/staff-roles/permissions",
      "/staff-roles/00000000-0000-4000-8000-000000000080",
      "/gym-details",
      "/setup-checklist",
    ]) {
      const result = await requestCustomerApi({
        path,
        organizationId: ORG_A,
        validateResponse: (value) => value,
      }, { resolveAuth: async () => auth, fetcher });
      assert.equal(result.ok, true, path);
      const resourceRequest = requests.find(({ url }) => url === `${API_URL}${path}`);
      assert.ok(resourceRequest, path);
      assert.deepEqual(resourceRequest.init.headers, {
        Authorization: "Bearer verified-token-a",
        "x-organization-id": ORG_A,
        "x-gymtrack-workspace": "selected",
      });
    }
  });
});

test("the role directory path allowlist still rejects traversal and non-role targets", async () => {
  await withApiEnv(async () => {
    const ownerContext = [{
      id: ORG_A,
      name: "A",
      role: "owner",
      status: "active",
      sites: [],
    }];
    let fetchCalls = 0;
    for (const path of [
      "/staff-roles/../admin/organizations",
      "/staff-roles/%2e%2e/admin/organizations",
      "/staff-roles/%2f..%2fadmin/organizations",
      "/staff-roles\\..\\admin\\organizations",
      "/staff-roles-extra",
      "/history-extra",
      "/setup-checklist-extra",
      "/v1/me/context",
      "//other.example/staff-roles",
    ]) {
      const result = await requestCustomerApi({
        path,
        organizationId: ORG_A,
        validateResponse: (value) => value,
      }, {
        resolveAuth: async () => auth,
        fetcher: async () => {
          fetchCalls += 1;
          return context(ownerContext);
        },
      });
      assert.equal(result.ok, false, path);
      if (!result.ok) assert.equal(result.failure, "validation", path);
    }
    assert.equal(fetchCalls, 0);
  });
});

test("the owner subscription path reaches the API and look-alike paths are rejected before dispatch", async () => {
  await withApiEnv(async () => {
    const requests = [];
    const ownerContext = [{
      id: ORG_A,
      name: "A",
      role: "owner",
      status: "active",
      sites: [],
    }];
    const fetcher = async (url, init) => {
      requests.push({ url, init });
      if (url.endsWith("/v1/me/context")) return context(ownerContext);
      return Response.json({ subscription: null });
    };
    const result = await requestCustomerApi({
      path: "/subscription",
      organizationId: ORG_A,
      validateResponse: (value) => value,
    }, { resolveAuth: async () => auth, fetcher });
    assert.equal(result.ok, true);
    const resourceRequest = requests.find(({ url }) => url === `${API_URL}/subscription`);
    assert.ok(resourceRequest);
    assert.deepEqual(resourceRequest.init.headers, {
      Authorization: "Bearer verified-token-a",
      "x-organization-id": ORG_A,
      "x-gymtrack-workspace": "selected",
    });

    let fetchCalls = 0;
    for (const path of [
      "/subscriptions",
      "/subscription-x",
      "/subscription/",
      "/subscription/unknown",
      `/subscription/${ORG_A}`,
      "//subscription",
      "/admin/subscription",
    ]) {
      const rejected = await requestCustomerApi({
        path,
        organizationId: ORG_A,
        validateResponse: (value) => value,
      }, {
        resolveAuth: async () => auth,
        fetcher: async () => {
          fetchCalls += 1;
          return context(ownerContext);
        },
      });
      assert.equal(rejected.ok, false, path);
      if (!rejected.ok) assert.equal(rejected.failure, "validation", path);
    }
    assert.equal(fetchCalls, 0);
  });
});

test("explicit multi-organization selection changes per request and fresh revocation denies data", async () => {
  await withApiEnv(async () => {
    const sentOrganizations = [];
    let hasAccess = true;
    const perform = (organizationId) => requestCustomerApi({
      path: "/members",
      organizationId,
      validateResponse: (value) => value,
    }, {
      resolveAuth: async () => auth,
      fetcher: async (url, init) => {
        if (url.endsWith("/v1/me/context")) {
          return context(hasAccess ? [
            { id: ORG_A, name: "A", role: "owner", status: "active", sites: [] },
            { id: ORG_B, name: "B", role: "manager", status: "active", sites: [] },
          ] : [{ id: ORG_A, name: "A", role: "owner", status: "active", sites: [] }]);
        }
        sentOrganizations.push(init.headers["x-organization-id"]);
        return customerResponse();
      },
    });
    assert.equal((await perform(ORG_A)).ok, true);
    assert.equal((await perform(ORG_B)).ok, true);
    hasAccess = false;
    const revoked = await perform(ORG_B);
    assert.deepEqual(sentOrganizations, [ORG_A, ORG_B, ORG_B]);
    assert.deepEqual(revoked, { ok: false, failure: "forbidden", requestGeneration: undefined });
  });
});

test("late organization A results cannot commit after switching to B or logging out", async () => {
  await withApiEnv(async () => {
    let customerDispatches = 0;
    let resolveBothDispatches;
    const bothDispatched = new Promise((resolve) => { resolveBothDispatches = resolve; });
    const pendingResponses = new Map();
    const fetcher = async (url, init) => {
      if (url.endsWith("/v1/me/context")) return context();
      const organizationId = init.headers["x-organization-id"];
      return new Promise((resolve) => {
        pendingResponses.set(organizationId, resolve);
        customerDispatches += 1;
        if (customerDispatches === 2) resolveBothDispatches();
      });
    };
    const makeRequest = (organizationId, requestGeneration) => requestCustomerApi({
      path: "/members",
      organizationId,
      requestGeneration,
      validateResponse: (value) => value,
    }, { resolveAuth: async () => auth, fetcher });

    const requestA = makeRequest(ORG_A, 1);
    const requestB = makeRequest(ORG_B, 2);
    await bothDispatched;
    pendingResponses.get(ORG_B)(customerResponse({ items: ["B"] }));
    const resultB = await requestB;
    const selectedB = { identityId: USER_ID, organizationId: ORG_B, requestGeneration: 2 };
    assert.equal(isCurrentCustomerApiResult(resultB, selectedB), true);

    pendingResponses.get(ORG_A)(customerResponse({ items: ["A"] }));
    const lateResultA = await requestA;
    assert.equal(isCurrentCustomerApiResult(lateResultA, selectedB), false);
    assert.equal(isCurrentCustomerApiResult(lateResultA, {
      identityId: null,
      organizationId: null,
      requestGeneration: 3,
    }), false);
    assert.equal(isCurrentCustomerApiResult(lateResultA, {
      identityId: "00000000-0000-4000-8000-000000000099",
      organizationId: ORG_B,
      requestGeneration: 3,
    }), false);
  });
});

test("missing, repeated, whitespace, malformed and unauthorized selections never return customer data", async () => {
  await withApiEnv(async () => {
    let contextCalls = 0;
    let customerCalls = 0;
    const fetcher = async (url) => {
      if (url.endsWith("/v1/me/context")) {
        contextCalls += 1;
        return context();
      }
      customerCalls += 1;
      return customerResponse();
    };
    for (const organizationId of [undefined, [ORG_A], [ORG_A, ORG_A], ` ${ORG_A}`, "not-a-uuid", "00000000-0000-0000-0000-000000000000"]) {
      const result = await requestCustomerApi({
        path: "/members",
        organizationId,
        validateResponse: (value) => value,
      }, { resolveAuth: async () => auth, fetcher });
      assert.equal(result.ok, false);
    }
    const unauthorized = await requestCustomerApi({
      path: "/members",
      organizationId: "00000000-0000-4000-8000-000000000099",
      validateResponse: (value) => value,
    }, { resolveAuth: async () => auth, fetcher });
    assert.equal(unauthorized.ok, false);
    if (!unauthorized.ok) assert.equal(unauthorized.failure, "forbidden");
    assert.equal(customerCalls, 1);
    assert.equal(contextCalls, 1);
  });
});

test("suspended and provisioning organizations with no operational sites remain readable by the adapter", async () => {
  await withApiEnv(async () => {
    for (const status of ["suspended", "provisioning"]) {
      const result = await requestCustomerApi({
        path: "/members",
        organizationId: ORG_A,
        validateResponse: (value) => value,
      }, {
        resolveAuth: async () => auth,
        fetcher: async (url) => url.endsWith("/v1/me/context")
          ? context([{ id: ORG_A, name: "A", role: "manager", status, sites: [] }])
          : customerResponse(),
      });
      assert.equal(result.ok, true, `${status} read should reach NestJS`);
    }
  });
});

test("feature authorization denial discards the read payload", async () => {
  await withApiEnv(async () => {
    let customerCalls = 0;
    const result = await requestCustomerApi({
      path: "/members",
      organizationId: ORG_A,
      validateResponse: (value) => value,
      authorizeOrganization: (organization) => organization.status === "active" && organization.sites.some((site) => site.id === "site-a"),
    }, {
      resolveAuth: async () => auth,
      fetcher: async (url) => {
        if (url.endsWith("/v1/me/context")) {
          return context([{ id: ORG_A, name: "A", role: "manager", status: "active", sites: [] }]);
        }
        customerCalls += 1;
        return customerResponse();
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.failure, "forbidden");
    assert.equal("data" in result, false);
    assert.equal(result.organization?.id, ORG_A);
    assert.equal(result.workspace?.organizationCount, 1);
    assert.equal(customerCalls, 1, "the read races the context and the denied payload is discarded");
  });
});

test("feature authorization accepts the canonical site shape without an isActive field", async () => {
  await withApiEnv(async () => {
    let customerCalls = 0;
    const result = await requestCustomerApi({
      path: "/members",
      organizationId: ORG_A,
      validateResponse: (value) => value,
      authorizeOrganization: (organization) => organization.sites.some((site) => site.id === "site-a"),
    }, {
      resolveAuth: async () => auth,
      fetcher: async (url) => url.endsWith("/v1/me/context")
        ? context([{ id: ORG_A, name: "A", role: "manager", status: "active", sites: [{ id: "site-a", name: "Main", timezone: "Africa/Casablanca" }] }])
        : (customerCalls += 1, customerResponse()),
    });
    assert.equal(result.ok, true);
    assert.equal(customerCalls, 1);
  });
});

test("context denial, malformed proof, and unavailable context never return customer data", async () => {
  await withApiEnv(async () => {
    const invalidOrganization = { id: ORG_A, name: "A", role: "owner", status: "active", sites: [] };
    for (const [contextResponse, expectedFailure] of [
      [new Response("", { status: 401 }), "unauthenticated"],
      [new Response("", { status: 403 }), "forbidden"],
      [new Response("", { status: 503 }), "unavailable"],
      [new Response("<html />", { status: 200 }), "unavailable"],
      [Response.json({ user: { id: USER_ID }, organizations: [{ ...invalidOrganization, id: "bad" }], platformAdmin: false }), "unavailable"],
      [Response.json({ user: { id: "00000000-0000-4000-8000-000000000099" }, organizations: [invalidOrganization], platformAdmin: false }), "unavailable"],
      [Response.json({ user: { id: USER_ID }, organizations: [{ ...invalidOrganization, role: "platform-admin" }], platformAdmin: false }), "unavailable"],
      [Response.json({ user: { id: USER_ID }, organizations: [{ ...invalidOrganization, status: "unknown" }], platformAdmin: false }), "unavailable"],
      [Response.json({ user: { id: USER_ID }, organizations: [invalidOrganization, null], platformAdmin: false }), "unavailable"],
    ]) {
      let customerCalls = 0;
      const result = await requestCustomerApi({
        path: "/members",
        organizationId: ORG_A,
        validateResponse: (value) => value,
      }, {
        resolveAuth: async () => auth,
        fetcher: async (url) => {
          if (url.endsWith("/v1/me/context")) return contextResponse;
          customerCalls += 1;
          return customerResponse();
        },
      });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.failure, expectedFailure);
      assert.equal(customerCalls, 1, "the denied context discards any raced resource payload");
    }
  });
});

test("status and matching application code map safely; mismatched codes fall back to status", async () => {
  await withApiEnv(async () => {
    const cases = [
      [400, "VALIDATION_ERROR", "validation"],
      [401, "UNAUTHENTICATED", "unauthenticated"],
      [403, "FORBIDDEN", "forbidden"],
      [404, "NOT_FOUND", "not-found"],
      [409, "ORGANIZATION_NOT_ACTIVE", "organization-inactive"],
      [409, "BUSINESS_CONFLICT", "conflict"],
      [409, "UNEXPECTED_CODE", "conflict"],
      [500, "INTERNAL_ERROR", "unavailable"],
      [503, "SERVICE_UNAVAILABLE", "unavailable"],
      [503, "FORBIDDEN", "unavailable"],
      [403, "ORGANIZATION_NOT_ACTIVE", "forbidden"],
      [418, "NOT_FOUND", "unavailable"],
    ];
    for (const [status, code, expected] of cases) {
      const result = await requestCustomerApi({
        path: "/members",
        organizationId: ORG_A,
        validateResponse: (value) => value,
      }, {
        resolveAuth: async () => auth,
        fetcher: async (url) => url.endsWith("/v1/me/context")
          ? context()
          : Response.json({ code, message: "provider or private backend detail" }, { status }),
      });
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.failure, expected, `${status} ${code}`);
        assert.equal(JSON.stringify(result).includes("provider or private"), false);
      }
    }
  });
});

test("mutations are dispatched once and network, server, or malformed success is uncertain", async () => {
  await withApiEnv(async () => {
    for (const response of [
      new Response("", { status: 500 }),
      new Response("", { status: 503 }),
      new Response("not-json", { status: 200 }),
      null,
    ]) {
      let customerCalls = 0;
      const result = await requestCustomerApi({
        path: "/members",
        method: "POST",
        body: { firstName: "A", phone: null, omitted: undefined },
        organizationId: ORG_A,
        validateResponse: (value) => value,
      }, {
        resolveAuth: async () => auth,
        fetcher: async (url, init) => {
          if (url.endsWith("/v1/me/context")) return context();
          customerCalls += 1;
          assert.deepEqual(JSON.parse(init.body), { firstName: "A", phone: null });
          if (response === null) throw new Error("network failure with private detail");
          return response;
        },
      });
      assert.equal(customerCalls, 1);
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.failure, "uncertain-mutation");
        assert.equal(result.mutationOutcome, "uncertain");
      }
    }
  });
});

test("mutation serialization failures are not dispatched or reported as uncertain", async () => {
  await withApiEnv(async () => {
    let customerCalls = 0;
    const circular = {};
    circular.self = circular;
    const result = await requestCustomerApi({
      path: "/members",
      method: "POST",
      body: circular,
      organizationId: ORG_A,
      validateResponse: (value) => value,
    }, {
      resolveAuth: async () => auth,
      fetcher: async (url) => {
        if (url.endsWith("/v1/me/context")) return context();
        customerCalls += 1;
        return customerResponse();
      },
    });
    assert.equal(customerCalls, 0);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure, "validation");
      assert.equal(result.code, "REQUEST_SERIALIZATION_FAILED");
      assert.equal(result.mutationOutcome, "not-dispatched");
    }
  });
});

test("a trustworthy mutation conflict is rejected after one customer dispatch", async () => {
  await withApiEnv(async () => {
    let customerCalls = 0;
    const result = await requestCustomerApi({
      path: "/members",
      method: "PATCH",
      body: { firstName: "Updated" },
      organizationId: ORG_A,
      validateResponse: (value) => value,
    }, {
      resolveAuth: async () => auth,
      fetcher: async (url) => {
        if (url.endsWith("/v1/me/context")) return context();
        customerCalls += 1;
        return Response.json({ code: "BUSINESS_CONFLICT" }, { status: 409 });
      },
    });
    assert.equal(customerCalls, 1);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure, "conflict");
      assert.equal(result.mutationOutcome, "rejected");
    }
  });
});

test("validators reject malformed read data and mutation data without fabricating success", async () => {
  await withApiEnv(async () => {
    for (const method of ["GET", "POST"]) {
      const result = await requestCustomerApi({
        path: "/members",
        method,
        ...(method === "POST" ? { body: { firstName: "A" } } : {}),
        organizationId: ORG_A,
        validateResponse: () => { throw new Error("validator detail"); },
      }, {
        resolveAuth: async () => auth,
        fetcher: async (url) => url.endsWith("/v1/me/context") ? context() : customerResponse({ arbitrary: true }),
      });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.failure, method === "POST" ? "uncertain-mutation" : "contract-error");
    }
  });
});

test("object response validators reject null, arrays, and incorrect resource envelopes", async () => {
  await withApiEnv(async () => {
    for (const payload of [null, [], { member: { id: "wrong-envelope" } }]) {
      const result = await requestCustomerApi({
        path: "/members",
        organizationId: ORG_A,
        validateResponse: (value) => {
          if (typeof value !== "object" || value === null || Array.isArray(value) || !Array.isArray(value.items)) {
            throw new Error("invalid response envelope");
          }
          return value;
        },
      }, {
        resolveAuth: async () => auth,
        fetcher: async (url) => url.endsWith("/v1/me/context") ? context() : Response.json(payload),
      });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.failure, "contract-error");
    }
  });
});

test("unconfigured transport and unauthenticated auth never dispatch the customer mutation", async () => {
  const previousUrl = process.env.NEXT_PUBLIC_API_URL;
  delete process.env.NEXT_PUBLIC_API_URL;
  try {
    let calls = 0;
    const missingConfig = await requestCustomerApi({
      path: "/members",
      method: "POST",
      body: {},
      organizationId: ORG_A,
      validateResponse: (value) => value,
    }, { resolveAuth: async () => auth, fetcher: async () => { calls += 1; return customerResponse(); } });
    assert.deepEqual(missingConfig, {
      ok: false,
      failure: "unavailable",
      requestGeneration: undefined,
      mutationOutcome: "not-dispatched",
    });
    assert.equal(calls, 0);
  } finally {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previousUrl;
  }
});

test("a pre-aborted caller signal returns a cancelled result without dispatch", async () => {
  await withApiEnv(async () => {
    const controller = new AbortController();
    controller.abort();
    let called = false;
    const result = await requestCustomerApi({
      path: "/members",
      organizationId: ORG_A,
      validateResponse: (value) => value,
      signal: controller.signal,
    }, {
      resolveAuth: async () => auth,
      fetcher: async () => {
        called = true;
        return customerResponse();
      },
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "REQUEST_CANCELLED");
  });
});

test("auth-time abort returns a cancelled result without dispatch", async () => {
  await withApiEnv(async () => {
    const controller = new AbortController();
    let called = false;
    const resultPromise = requestCustomerApi({
      path: "/members",
      organizationId: ORG_A,
      validateResponse: (value) => value,
      signal: controller.signal,
    }, {
      resolveAuth: async () => {
        await new Promise((resolve) => controller.signal.addEventListener("abort", resolve, { once: true }));
        return auth;
      },
      fetcher: async () => {
        called = true;
        return customerResponse();
      },
    });
    controller.abort();
    const result = await resultPromise;
    assert.equal(called, false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "REQUEST_CANCELLED");
  });
});

test("a cancelled projected read keeps its cancellation and never falls back to context", async () => {
  await withApiEnv(async () => {
    const controller = new AbortController();
    const paths = [];
    const result = await requestCustomerApi({
      path: "/members",
      organizationId: ORG_A,
      validateResponse: (value) => value,
      signal: controller.signal,
      requestGeneration: 7,
    }, {
      resolveAuth: async () => auth,
      fetcher: async (url) => {
        paths.push(new URL(url).pathname);
        controller.abort();
        throw controller.signal.reason;
      },
    });
    assert.deepEqual(paths, ["/members"]);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "REQUEST_CANCELLED");
      assert.equal(result.failure, "unavailable");
      assert.equal(result.requestGeneration, 7);
    }
  });
});

const WORKSPACE_ORG = {
  id: ORG_A, name: "A", role: "owner", status: "active", sites: [],
  cashPinRequired: true, hasCashPin: false,
};

function workspaceResponse(data, workspace = {
  user: { id: USER_ID, email: "owner@example.test" },
  organization: WORKSPACE_ORG,
  organizationCount: 2,
  platformAdmin: false,
}, status = 200) {
  return Response.json({ data, workspace }, { status, headers: { "x-gymtrack-workspace": "selected" } });
}

test("an eligible read uses the selected-workspace projection and makes no context call", async () => {
  await withApiEnv(async () => {
    const urls = [];
    const result = await requestCustomerApi({
      path: "/members",
      organizationId: ORG_A,
      validateResponse: (value) => {
        if (!Array.isArray(value?.items)) throw new Error("shape");
        return value;
      },
    }, {
      resolveAuth: async () => auth,
      fetcher: async (url) => {
        urls.push(url);
        return workspaceResponse({ items: [] });
      },
    });
    assert.deepEqual(urls, [`${API_URL}/members`]);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.data, { items: [] });
      assert.deepEqual(result.organization, WORKSPACE_ORG);
      assert.equal(result.workspace.organizationCount, 2);
      assert.equal(result.workspace.platformAdmin, false);
    }
  });
});

test("six list reads through separate requesters take six business calls and zero context calls", async () => {
  await withApiEnv(async () => {
    const urls = [];
    const fetcher = async (url) => {
      urls.push(url);
      return workspaceResponse({ items: [] });
    };
    for (let page = 0; page < 6; page += 1) {
      const request = createCustomerApiRequester({ resolveAuth: async () => auth, fetcher });
      const result = await request({ path: `/members?offset=${page * 25}`, organizationId: ORG_A, validateResponse: (value) => value });
      assert.equal(result.ok, true);
    }
    assert.equal(urls.length, 6);
    assert.equal(urls.filter((url) => url.endsWith("/v1/me/context")).length, 0);
  });
});

test("a malformed, mismatched or foreign-identity workspace never returns customer data", async () => {
  await withApiEnv(async () => {
    const cases = [
      workspaceResponse({ items: [] }, { user: { id: USER_ID }, organization: { ...WORKSPACE_ORG, id: ORG_B }, organizationCount: 1, platformAdmin: false }),
      workspaceResponse({ items: [] }, { user: { id: "00000000-0000-4000-8000-000000000099" }, organization: WORKSPACE_ORG, organizationCount: 1, platformAdmin: false }),
      workspaceResponse({ items: [] }, { user: { id: USER_ID }, organization: WORKSPACE_ORG, organizationCount: 0, platformAdmin: false }),
      workspaceResponse({ items: [] }, { user: { id: USER_ID }, organization: { ...WORKSPACE_ORG, hasCashPin: "no" }, organizationCount: 1, platformAdmin: false }),
      workspaceResponse({ items: [] }, { user: { id: USER_ID }, organization: { ...WORKSPACE_ORG, hasCashPin: undefined }, organizationCount: 1, platformAdmin: false }),
      workspaceResponse({ items: [] }, { user: { id: USER_ID }, organization: { ...WORKSPACE_ORG, cashPinRequired: undefined }, organizationCount: 1, platformAdmin: false }),
      workspaceResponse({ items: [] }, { user: { id: USER_ID }, organization: { ...WORKSPACE_ORG, sites: [{ id: "bad", name: "S", timezone: "UTC" }] }, organizationCount: 1, platformAdmin: false }),
      workspaceResponse({ items: [] }, { user: { id: USER_ID }, organization: WORKSPACE_ORG, organizationCount: 1 }),
      Response.json({ items: [] }, { headers: { "x-gymtrack-workspace": "selected" } }),
    ];
    for (const response of cases) {
      const urls = [];
      const result = await requestCustomerApi({ path: "/members", organizationId: ORG_A, validateResponse: (value) => value }, {
        resolveAuth: async () => auth,
        fetcher: async (url) => { urls.push(url); return response.clone(); },
      });
      assert.equal(result.ok, false);
      assert.equal(result.failure, "contract-error");
      assert.equal("data" in result, false);
      assert.deepEqual(urls, [`${API_URL}/members`]);
    }
  });
});

test("feature authorization refuses a projected workspace and discards the payload", async () => {
  await withApiEnv(async () => {
    const result = await requestCustomerApi({
      path: "/members", organizationId: ORG_A, validateResponse: (value) => value,
      authorizeOrganization: (organization) => organization.role !== "owner",
    }, { resolveAuth: async () => auth, fetcher: async () => workspaceResponse({ items: ["secret"] }) });
    assert.deepEqual(result.ok ? result.data : result.failure, "forbidden");
  });
});

test("an API refusal on a projected read maps directly without a context call", async () => {
  await withApiEnv(async () => {
    for (const [status, expected] of [[401, "unauthenticated"], [403, "forbidden"], [404, "not-found"]]) {
      const urls = [];
      const result = await requestCustomerApi({ path: "/members", organizationId: ORG_A, validateResponse: (value) => value }, {
        resolveAuth: async () => auth,
        fetcher: async (url) => { urls.push(url); return Response.json({ code: "X" }, { status }); },
      });
      assert.equal(result.ok, false);
      assert.equal(result.failure, expected);
      assert.deepEqual(urls, [`${API_URL}/members`]);
    }
  });
});

test("an unavailable projected read keeps its mapped failure and makes zero context calls", async () => {
  await withApiEnv(async () => {
    const cases = [
      ["timeout", async () => { throw new DOMException("The operation timed out.", "TimeoutError"); }, 0, "NETWORK_FAILURE"],
      ["transport", async () => { throw new TypeError("fetch failed"); }, 0, "NETWORK_FAILURE"],
      ["503", async () => Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 }), 503, "SERVICE_UNAVAILABLE"],
      ["500", async () => Response.json({ code: "INTERNAL_ERROR" }, { status: 500 }), 500, "INTERNAL_ERROR"],
      ["malformed body", async () => new Response("<html />", { status: 200, headers: { "x-gymtrack-workspace": "selected" } }), 502, "MALFORMED_RESPONSE"],
    ];
    for (const [label, respond, status, code] of cases) {
      const paths = [];
      const result = await requestCustomerApi({
        path: "/members",
        organizationId: ORG_A,
        validateResponse: (value) => value,
        requestGeneration: 3,
      }, {
        resolveAuth: async () => auth,
        fetcher: async (url) => {
          paths.push(new URL(url).pathname);
          if (url.endsWith("/v1/me/context")) return context();
          return respond();
        },
      });
      assert.deepEqual(paths, ["/members"], label);
      assert.equal(result.ok, false, label);
      if (!result.ok) {
        assert.equal(result.failure, "unavailable", label);
        assert.equal(result.status, status, label);
        assert.equal(result.code, code, label);
        assert.equal(result.correlationKey, `${USER_ID}:${ORG_A}`, label);
        assert.equal(result.requestGeneration, 3, label);
        assert.equal("data" in result, false, label);
      }
    }
  });
});

test("an older API without the projection falls back to the fresh context proof", async () => {
  await withApiEnv(async () => {
    const urls = [];
    const result = await requestCustomerApi({ path: "/members", organizationId: ORG_B, validateResponse: (value) => value }, {
      resolveAuth: async () => auth,
      fetcher: async (url) => { urls.push(url); return url.endsWith("/v1/me/context") ? context([]) : customerResponse({ items: ["x"] }); },
    });
    assert.equal(result.ok, false);
    assert.equal(result.failure, "forbidden");
    assert.equal(urls.length, 2);
  });
});

test("mutations and explicit opt-outs never request the workspace projection", async () => {
  await withApiEnv(async () => {
    const headers = [];
    const fetcher = async (url, init) => {
      if (url.endsWith("/v1/me/context")) return context([{ ...WORKSPACE_ORG }]);
      headers.push(init.headers);
      return customerResponse({ id: "x" });
    };
    await requestCustomerApi({ path: "/members", method: "POST", body: {}, organizationId: ORG_A, validateResponse: (value) => value }, { resolveAuth: async () => auth, fetcher });
    await requestCustomerApi({ path: "/members", workspace: false, organizationId: ORG_A, validateResponse: (value) => value }, { resolveAuth: async () => auth, fetcher });
    assert.equal(headers.length, 2);
    for (const header of headers) assert.equal("x-gymtrack-workspace" in header, false);
  });
});

test("an authoritative GET cannot forward an idempotency key outside registration receipt lookup", async () => {
  let calls = 0;
  const request = createCustomerApiRequester({
    resolveAuth: async () => ({user:{id:USER_ID,email:null},accessToken:TOKEN_A}),
    fetcher: async () => { calls++; return Response.json({items:[]}); },
  });
  const result = await request.lookup({
    path:"/members",
    organizationId:ORG_A,
    idempotencyKey:"00000000-0000-4000-8000-000000000011",
    validateResponse:value=>value,
  });
  assert.equal(result.ok, false);
  assert.equal(result.failure, "validation");
  assert.equal(calls, 0);
});

test("an access check lookup sends one scoped GET without context or a workspace projection", async () => {
  await withApiEnv(async () => {
    const calls = [];
    const request = createCustomerApiRequester({
      resolveAuth: async () => ({ user: { id: USER_ID, email: null }, accessToken: TOKEN_A }),
      fetcher: async (url, init) => {
        calls.push({ url, headers: init.headers });
        return Response.json({ organizationId: ORG_A, accessFingerprint: "A".repeat(43) });
      },
    });
    const result = await request.lookup({ path: "/access-check", organizationId: ORG_A, validateResponse: value => value });
    assert.equal(result.ok, true);
    assert.deepEqual(result.data, { organizationId: ORG_A, accessFingerprint: "A".repeat(43) });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/access-check"));
    assert.equal(calls[0].headers["x-organization-id"], ORG_A.toLowerCase());
    assert.equal("x-gymtrack-workspace" in calls[0].headers, false);
  });
});
