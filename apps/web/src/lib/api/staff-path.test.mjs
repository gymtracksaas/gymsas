import test from "node:test";
import assert from "node:assert/strict";

import { requestCustomerApi } from "./customer-api.ts";

const API_URL = "https://api.example.test";
const USER_ID = "00000000-0000-4000-8000-000000000010";
const ORG_A = "00000000-0000-4000-8000-000000000001";
const STAFF_ID = "00000000-0000-4000-8000-000000000033";

async function withApiEnv(fn) {
  const previousUrl = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = API_URL;
  try {
    return await fn();
  } finally {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previousUrl;
  }
}

const auth = { user: { id: USER_ID, email: "owner@example.test" }, accessToken: "verified-token" };

function context(organizations) {
  return Response.json({
    user: { id: USER_ID, email: "owner@example.test" },
    organizations,
    platformAdmin: false,
  });
}

const ownerContext = [{
  id: ORG_A,
  name: "A",
  role: "owner",
  status: "active",
  sites: [],
}];

test("the staff workspace path reaches the API through the reviewed transport", async () => {
  await withApiEnv(async () => {
    const requests = [];
    const fetcher = async (url, init) => {
      requests.push({ url, init });
      if (url.endsWith("/v1/me/context")) return context(ownerContext);
      return Response.json({ items: [], limit: 25, offset: 0, hasMore: false });
    };

    const list = await requestCustomerApi({
      path: "/staff?limit=25&offset=0",
      organizationId: ORG_A,
      validateResponse: (value) => value,
    }, { resolveAuth: async () => auth, fetcher });
    assert.equal(list.ok, true);
    assert.equal(requests.at(-1).url, `${API_URL}/staff?limit=25&offset=0`);
    assert.deepEqual(requests.at(-1).init.headers, {
      Authorization: "Bearer verified-token",
      "x-organization-id": ORG_A,
    });

    const deactivate = await requestCustomerApi({
      path: `/staff/${STAFF_ID}/deactivate`,
      organizationId: ORG_A,
      method: "POST",
      validateResponse: (value) => value,
    }, {
      resolveAuth: async () => auth,
      fetcher: async (url, init) => {
        requests.push({ url, init });
        return url.endsWith("/v1/me/context")
          ? context(ownerContext)
          : Response.json({ staff: { id: STAFF_ID }, changed: true });
      },
    });
    assert.equal(deactivate.ok, true);
    assert.equal(requests.at(-1).init.method, "POST");
    assert.equal(requests.at(-1).url, `${API_URL}/staff/${STAFF_ID}/deactivate`);
  });
});

test("the staff path allowlist still rejects traversal and non-staff targets", async () => {
  await withApiEnv(async () => {
    let fetchCalls = 0;
    for (const path of [
      "/staff/../admin/organizations",
      "/staff/%2e%2e/admin/organizations",
      "/staff/%2f..%2fadmin/organizations",
      "/staff\\..\\admin\\organizations",
      "/v1/me/context",
      "//other.example/staff",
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

test("a deactivated staff member has no organization to dispatch staff actions for", async () => {
  await withApiEnv(async () => {
    let resourceCalls = 0;
    const result = await requestCustomerApi({
      path: "/staff",
      organizationId: ORG_A,
      validateResponse: (value) => value,
    }, {
      resolveAuth: async () => auth,
      // Fresh context after revocation: the organization is gone.
      fetcher: async (url) => {
        if (url.endsWith("/v1/me/context")) return context([]);
        resourceCalls += 1;
        return Response.json({ items: [] });
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.failure, "forbidden");
    assert.equal(resourceCalls, 0);
  });
});
