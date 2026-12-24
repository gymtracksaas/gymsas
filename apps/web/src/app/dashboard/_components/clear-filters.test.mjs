import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);

const organization = {
  id: id(1),
  name: "Atlas Gym",
  role: "owner",
  status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false,
  hasCashPin: false,
};

async function render(file, params, status = 200) {
  let requests = 0;
  globalThis.fetch = async (url) => {
    requests++;
    if (status !== 200) return Response.json({ code: "SERVICE_UNAVAILABLE" }, { status });
    return Response.json({
      data: { items: [], limit: 25, offset: Number(new URL(String(url)).searchParams.get("offset")), hasMore: false },
      workspace: { user, organization, organizationCount: 1, platformAdmin: false },
    }, { headers: { "x-gymtrack-workspace": "selected" } });
  };
  const html = await renderDashboardFile(file, "default", {
    searchParams: Promise.resolve({ organization: organization.id, ...params }),
  });
  const clear = [...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*>(?:Clear filters|Réinitialiser)<\/a>/g)].map((match) => match[1]);
  return { html, clear, requests };
}

for (const [file, path, blank, unavailable] of [
  ["members/page.tsx", "/dashboard/members", { q: "  ", siteId: "" }, "Members are unavailable"],
  ["plans/page.tsx", "/dashboard/plans", { q: "  " }, "Plans are unavailable"],
  ["memberships/page.tsx", "/dashboard/memberships", { siteId: "", memberId: "" }, "Memberships unavailable"],
]) {
  const target = `${path}?organization=${organization.id}`;

  test(`${path} offers Clear filters only while the address holds a filter`, async () => {
    for (const params of [{}, { offset: "25" }, blank]) {
      const list = await render(file, params);
      assert.deepEqual(list.clear, [], JSON.stringify(params));
      assert.equal(list.requests, 1);
    }
    const filtered = await render(file, { status: "active", offset: "25" });
    assert.deepEqual(filtered.clear, [target]);
    assert.equal(filtered.requests, 1);
  });

  test(`${path} keeps Clear filters when the filter is invalid or the list fails`, async () => {
    const invalid = await render(file, { status: "unknown" });
    assert.match(invalid.html, new RegExp(unavailable));
    assert.deepEqual(invalid.clear, [target]);
    assert.equal(invalid.requests, 0);
    const failed = await render(file, { status: "active" }, 503);
    assert.match(failed.html, new RegExp(unavailable));
    assert.deepEqual(failed.clear, [target]);
    const unfiltered = await render(file, {}, 503);
    assert.match(unfiltered.html, new RegExp(unavailable));
    assert.deepEqual(unfiltered.clear, []);
  });
}

test("Caisse keeps Réinitialiser when the filter is invalid or the ledger fails", async () => {
  const target = `/dashboard/payments?organization=${organization.id}`;
  const invalid = await render("payments/page.tsx", { reversal: "unknown" });
  assert.match(invalid.html, /Caisse indisponible/);
  assert.deepEqual(invalid.clear, [target]);
  assert.equal(invalid.requests, 0);
  const failed = await render("payments/page.tsx", { reversal: "active" }, 503);
  assert.match(failed.html, /Caisse indisponible/);
  assert.deepEqual(failed.clear, [target]);
  assert.deepEqual((await render("payments/page.tsx", {}, 503)).clear, []);
});

test("a filter on a site outside the reader's access can still be cleared", async () => {
  const siteId = id(3);
  const reader = { ...organization, role: "custom", customRole: { id: id(9), name: "Reader", permissions: [] } };
  const refuse = async (file, member) => {
    globalThis.fetch = async (url) => new URL(String(url)).pathname === "/v1/me/context"
      ? Response.json({ user, organizations: [member], platformAdmin: false })
      : Response.json({ code: "FORBIDDEN" }, { status: 403 });
    const html = await renderDashboardFile(file, "default", {
      searchParams: Promise.resolve({ organization: organization.id, siteId, status: "active" }),
    });
    assert.match(html, new RegExp(`data-shell="${organization.id}"`));
    return [...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*>(?:Clear filters|Réinitialiser)<\/a>/g)].map((match) => match[1]);
  };
  for (const page of ["members", "memberships", "plans", "payments"]) {
    assert.deepEqual(await refuse(`${page}/page.tsx`, organization), [`/dashboard/${page}?organization=${organization.id}`], page);
    assert.deepEqual(await refuse(`${page}/page.tsx`, reader), [], `${page} without the permission`);
  }
});
