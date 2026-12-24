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
const plan = {
  id: id(3), organizationId: id(1), name: "Annuel", description: null, durationMonths: 12,
  price: "1250.00", currency: "MAD", isActive: true,
  createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z",
};
const membership = {
  id: id(4), organizationId: id(1), siteId: id(2), memberId: id(5), planId: id(3), status: "active",
  startDate: "2026-12-01", endDate: "2027-11-30", createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z",
  validity: { status: "active", timezone: "Africa/Casablanca", localDate: "2026-12-24", evaluatedAt: "2026-12-24T10:00:00Z" },
  relations: {
    member: { access: "granted", id: id(5), organizationId: id(1), siteId: id(2), firstName: "Sara", lastName: "Demo" },
    plan: { access: "granted", id: id(3), organizationId: id(1), name: "Annuel", price: "1250.00", currency: "MAD", durationMonths: 12 },
  },
};

for (const [file, params, answer] of [
  ["plans/page.tsx", {}, () => ({ items: [plan], limit: 25, offset: 0, hasMore: false })],
  ["plans/[planId]/page.tsx", { planId: plan.id }, () => plan],
  ["memberships/[membershipId]/page.tsx", { membershipId: membership.id }, (path) =>
    path.endsWith("/membership-periods") ? { items: [], hasMore: false } : membership],
]) {
  test(`${file} writes the price once in the shared amount format`, async () => {
    globalThis.fetch = async (url) => Response.json({
      data: answer(new URL(String(url)).pathname),
      workspace: { user, organization, organizationCount: 1, platformAdmin: false },
    }, { headers: { "x-gymtrack-workspace": "selected" } });
    const html = await renderDashboardFile(file, "default", {
      params: Promise.resolve(params),
      searchParams: Promise.resolve({ organization: organization.id }),
    });
    assert.equal(html.split("1\u00a0250,00\u00a0MAD").length, 2);
    assert.doesNotMatch(html, /1250[.,]00/);
  });
}
