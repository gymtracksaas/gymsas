import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION = id(1);
const RECORD = id(5);
signInForPageRender({ id: id(10), email: "staff@example.test" });

const limited = {
  id: ORGANIZATION,
  name: "Atlas Gym",
  role: "custom",
  status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false,
  hasCashPin: false,
  customRole: { id: id(9), name: "Accounts", permissions: ["payments.summary.read"] },
};
const otherGym = { ...limited, id: id(99), name: "Other Gym" };

let organizations = [];
let businessStatus = 403;
let paths = [];
globalThis.fetch = async (url) => {
  const { pathname } = new URL(String(url));
  paths.push(pathname);
  if (pathname === "/v1/me/context") {
    return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations, platformAdmin: false });
  }
  return Response.json({ code: businessStatus === 403 ? "FORBIDDEN" : "SERVICE_UNAVAILABLE" }, { status: businessStatus });
};

beforeEach(() => {
  organizations = [limited, otherGym];
  businessStatus = 403;
  paths = [];
});

const roleDenied = /Your role does not include/;
const screens = [
  ["members/page.tsx", "default", "Members", roleDenied],
  ["members/[memberId]/page.tsx", "default", "Members", roleDenied],
  ["members/[memberId]/edit/screen.tsx", "EditMemberScreen", "Members", roleDenied],
  ["memberships/page.tsx", "default", "Memberships", /Your role cannot (?:read|edit|create) memberships/],
  ["memberships/[membershipId]/page.tsx", "default", "Memberships", /Your role cannot (?:read|edit|create) memberships/],
  ["memberships/[membershipId]/edit/screen.tsx", "EditMembershipScreen", "Memberships", /Your role cannot (?:read|edit|create) memberships/],
  ["memberships/new/screen.tsx", "NewMembershipScreen", "Memberships", /Your role cannot (?:read|edit|create) memberships/, { memberId: RECORD }],
  ["plans/page.tsx", "default", "Plans", roleDenied],
  ["plans/[planId]/page.tsx", "default", "Plans", roleDenied],
  ["deadlines/page.tsx", "default", "Échéances", roleDenied],
  ["payments/page.tsx", "default", "Caisse", roleDenied],
  ["sites/page.tsx", "default", "Sites", roleDenied],
  ["staff/page.tsx", "default", "Staff", roleDenied],
  ["staff/[staffMembershipId]/page.tsx", "default", "Staff", roleDenied],
  ["announcements/page.tsx", "default", "Annonces", roleDenied],
  ["roles/page.tsx", "default", "Roles", roleDenied],
  ["roles/[roleId]/page.tsx", "default", "Roles", roleDenied],
  ["roles/new/screen.tsx", "NewRoleScreen", "Roles", roleDenied],
];

function render(file, name, search = {}, props = {}) {
  const record = { memberId: RECORD, membershipId: RECORD, planId: RECORD, staffMembershipId: RECORD, roleId: RECORD };
  return renderDashboardFile(file, name, {
    params: Promise.resolve(record),
    searchParams: Promise.resolve({ organization: ORGANIZATION, ...search }),
    ...props,
  });
}

for (const [file, name, label, message, search] of screens) {
  test(`${file} keeps the gym's menu and names the missing access when the role is refused`, async () => {
    const html = await render(file, name, search);
    assert.match(html, new RegExp(`data-shell="${ORGANIZATION}"`));
    assert.match(html, new RegExp(`data-trail="${label}"`));
    assert.doesNotMatch(html, /data-cleared/);
    assert.match(html, message);
    assert.doesNotMatch(html, /access to this organization|propriétaire/);
    assert.match(html, new RegExp(`href="/dashboard\\?organization=${ORGANIZATION}"`));
    assert.ok(paths.filter((path) => path === "/v1/me/context").length <= 1, paths.join(" "));
  });

  test(`${file} shows nothing of the gym after access to it is lost`, async () => {
    organizations = [otherGym];
    const html = await render(file, name, search);
    assert.match(html, /data-cleared/);
    assert.doesNotMatch(html, /data-shell|Atlas Gym|Accounts|organization=/);
  });

  test(`${file} treats an outage as an outage`, async () => {
    businessStatus = 503;
    const html = await render(file, name, search);
    assert.match(html, /data-cleared/);
    assert.doesNotMatch(html, /data-shell|does not include/);
    assert.ok(!paths.includes("/v1/me/context"), paths.join(" "));
  });
}

test("a refused form dialog explains the refusal without a second workspace frame", async () => {
  const html = await render("members/[memberId]/edit/screen.tsx", "EditMemberScreen", {}, { inDialog: true });
  assert.match(html, roleDenied);
  assert.doesNotMatch(html, /data-shell|data-cleared/);
});
