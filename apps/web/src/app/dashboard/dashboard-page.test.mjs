import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "staff@example.test" };
signInForPageRender(user);

const owner = {
  id: id(1),
  name: "Atlas Gym",
  role: "owner",
  status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false,
  hasCashPin: false,
};
const custom = (permissions, overrides = {}) => ({
  ...owner,
  role: "custom",
  customRole: { id: id(9), name: "Front desk", permissions },
  ...overrides,
});
const cashier = custom(["members.read", "members.create", "memberships.read", "memberships.create", "plans.read", "periods.read", "periods.generate", "payments.collect"]);
const bucket = { count: 1, netAmountMinor: "30000", reversedCount: 0, reversedAmountMinor: "0" };
const empty = { items: [], hasMore: false };

async function dashboard(organization, workspace = {}) {
  const paths = [];
  globalThis.fetch = async (url) => {
    paths.push(new URL(String(url)).pathname);
    return new Response([
      { workspace: { user, organization, organizationCount: 1, platformAdmin: false, ...workspace } },
      { upcoming: empty },
      { expired: empty },
      { summary: { currency: "MAD", today: bucket, week: bucket, month: bucket, sites: [], assistants: [] } },
    ].map((section) => JSON.stringify(section) + "\n").join(""), { headers: { "content-type": "application/x-ndjson" } });
  };
  const html = await renderDashboardFile("page.tsx", "default", { searchParams: Promise.resolve({ organization: organization.id }) });
  return { html, paths };
}

function shortcuts(html) {
  const nav = html.match(/<nav aria-label="Quick access"[^>]*>(.*?)<\/nav>/)?.[1] ?? "";
  return [...nav.matchAll(/href="\/dashboard\/([a-z]+)\?organization=/g)].map((match) => match[1]);
}

function assertOrder(html, landmarks) {
  let previous = -1;
  for (const landmark of landmarks) {
    const position = html.indexOf(landmark);
    assert.ok(position > previous, `${landmark} is out of order`);
    assert.equal(html.indexOf(landmark, position + 1), -1, `${landmark} is repeated`);
    previous = position;
  }
}

test("an Owner starts with the member search and ends with the account details, in one request", async () => {
  const { html, paths } = await dashboard(owner, { organizationCount: 2 });
  assertOrder(html, [
    'id="dashboard-heading"', "New member &amp; cash", 'id="dashboard-member-search"', 'id="expiring-deadlines-heading"',
    'id="expired-deadlines-heading"', 'id="cash-overview-heading"', 'aria-label="Quick access"', "<details", 'id="sites-heading"',
    'id="role-heading"', 'id="lifecycle-heading"', 'id="access-heading"', 'href="/select-organization"',
  ]);
  assert.deepEqual(shortcuts(html), ["members", "memberships", "plans", "staff", "roles"]);
  assert.match(html, /Africa\/Casablanca/);
  assert.match(html, /staff@example\.test/);
  assert.deepEqual(paths, ["/dashboard-overview"]);
});

test("a cashier without a cash code reads the message above the search", async () => {
  const { html } = await dashboard({ ...cashier, cashPinRequired: true });
  assertOrder(html, ["New member &amp; cash", 'id="cash-setup-heading"', 'id="dashboard-member-search"', 'id="expiring-deadlines-heading"']);
  assert.deepEqual(shortcuts(html), ["members", "memberships", "plans"]);
  assert.doesNotMatch(html, /id="cash-overview-heading"/);
});

test("a suspended gym shows its status above the search and offers no registration", async () => {
  const { html } = await dashboard({ ...owner, status: "suspended" });
  assertOrder(html, ['id="dashboard-heading"', 'id="workspace-state-heading"', 'id="dashboard-member-search"', "<details"]);
  assert.doesNotMatch(html, /New member &amp; cash/);
});

test("a role that only reads cash totals gets the totals and Your access, with no search or shortcuts", async () => {
  const { html } = await dashboard(custom(["payments.summary.read"]));
  assertOrder(html, ['id="dashboard-heading"', 'id="cash-overview-heading"', "<details"]);
  assert.doesNotMatch(html, /dashboard-member-search|Quick access|New member &amp; cash|deadlines-heading/);
});

test("a role with one page gets one shortcut", async () => {
  assert.deepEqual(shortcuts((await dashboard(custom(["plans.read"]))).html), ["plans"]);
});
