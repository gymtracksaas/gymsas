import assert from "node:assert/strict";
import test from "node:test";

import { AdminApiError, AdminContractError } from "./admin-client.ts";
import { closePreparedImport, getPreparedImports, normalizePreparedImportPage } from "./admin-prepared-imports.ts";
import { tryRequestGymtrackPreparedImport } from "./server-api.ts";

const GYM = "11111111-1111-4111-8111-111111111111";
const SITE = "22222222-2222-4222-8222-222222222222";
const item = {
  id: "33333333-3333-4333-8333-333333333333", siteName: "Centre", preparedBy: "team@example.test", totalRows: 2,
  state: "waiting", createdAt: "2026-12-30T10:00:00.000Z", expiresAt: "2027-01-06T10:00:00.000Z",
  answeredAt: null, sourceDeletedAt: null, sourceDeletedBy: null,
};
const page = {
  enabled: true, organization: { id: GYM, name: "Atlas", status: "active" },
  owner: { name: "Nadia", email: "nadia@example.test", phone: null },
  sites: [{ id: SITE, name: "Centre" }], items: [item],
};

function api(answer, status = 200) {
  const calls = [];
  return {
    calls,
    resolveAuth: async () => ({ user: { id: "admin-1", email: null }, accessToken: "token" }),
    fetcher: async (url, init = {}) => {
      const { pathname, search } = new URL(String(url));
      calls.push({ method: init.method ?? "GET", path: `${pathname}${search}`, headers: init.headers, bytes: init.body?.byteLength });
      return Response.json(answer, { status });
    },
  };
}

process.env.NEXT_PUBLIC_API_URL ??= "https://api.example.test";

test("the prepared import page keeps only the expected fields", () => {
  assert.deepEqual(normalizePreparedImportPage({ ...page, items: [{ ...item, fullName: "Private" }] }), page);
  assert.equal(normalizePreparedImportPage({ ...page, owner: null }).owner, null);
});

test("an unreadable prepared import answer is refused", () => {
  for (const invalid of [
    null, { ...page, enabled: undefined }, { ...page, organization: null }, { ...page, items: null },
    { ...page, items: [{ ...item, state: "unknown" }] }, { ...page, items: [{ ...item, answeredAt: "soon" }] },
  ]) assert.throws(() => normalizePreparedImportPage(invalid), AdminContractError);
});

test("the page and each decision use one request", async () => {
  const { calls, ...dependencies } = api(page);
  await getPreparedImports(GYM, dependencies);
  await closePreparedImport(GYM, item.id, "withdraw", dependencies);
  await closePreparedImport(GYM, item.id, "source-deleted", dependencies);
  const base = `/v1/admin/organizations/${GYM}/member-imports`;
  assert.deepEqual(calls.map(({ method, path }) => [method, path]), [
    ["GET", base], ["POST", `${base}/${item.id}/withdraw`], ["POST", `${base}/${item.id}/source-deleted`],
  ]);
  await assert.rejects(getPreparedImports(GYM, api({ code: "NOT_FOUND" }, 404)), (error) =>
    error instanceof AdminApiError && error.status === 404);
});

test("checking and sending a file never share a path", async () => {
  const { calls, ...dependencies } = api({});
  const init = { ...dependencies, binaryBody: new Uint8Array(3), importFilename: "members.csv" };
  await tryRequestGymtrackPreparedImport(GYM, SITE, "check", init);
  await tryRequestGymtrackPreparedImport(GYM, SITE, "send", init);
  const base = `/v1/admin/organizations/${GYM}/member-imports`;
  assert.deepEqual(calls.map(({ path, bytes }) => [path, bytes]), [
    [`${base}/check?siteId=${SITE}`, 3], [`${base}?siteId=${SITE}`, 3],
  ]);
  assert.equal(calls[0].headers["x-import-filename"], "members.csv");
  const refused = await tryRequestGymtrackPreparedImport("../other", SITE, "send", init);
  assert.equal(refused.ok, false);
  assert.equal(calls.length, 2);
});
