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
const permission = (key, label, overrides = {}) => ({
  key, label, group: "Members", boundary: "site", grantable: true, implemented: true, activated: true, requires: [], limitation: null, ...overrides,
});
const catalog = {
  catalogVersion: 7,
  items: [
    permission("members.read", "View members"),
    permission("members.create", "Add members", { activated: false, requires: ["members.read"] }),
  ],
};
const role = {
  id: id(20), organizationId: organization.id, name: "Front desk", catalogVersion: 7,
  permissions: ["members.read"], createdAt: "2026-10-20T09:00:00.000Z",
};
const staff = {
  id: id(30), organizationId: organization.id, authUserId: id(31), displayName: "Salma", contactEmail: "salma@example.test",
  customRoleId: role.id, customRoleName: role.name, role: null, status: "active", revokedAt: null, siteIds: [id(2)], assignmentRevision: 1,
  createdAt: "2026-10-12T12:00:00.000Z",
};

async function render(file, responses) {
  const paths = [];
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(String(url));
    paths.push(pathname);
    return Response.json({
      data: responses[pathname],
      workspace: { user, organization, organizationCount: 1, platformAdmin: false },
    }, { headers: { "x-gymtrack-workspace": "selected" } });
  };
  const html = await renderDashboardFile(file, "default", {
    params: Promise.resolve({ roleId: role.id, staffMembershipId: staff.id }),
    searchParams: Promise.resolve({ organization: organization.id }),
  });
  const text = html.split("<").map((part) => part.slice(part.indexOf(">") + 1)).join(" ").replace(/\s+/g, " ");
  assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-|\bmembers\.[a-z]|catalogue|access token|live assignment|\d{4}-\d{2}-\d{2}T/i);
  return { text, paths };
}

const roleDetail = (overrides) => render("roles/[roleId]/page.tsx", { [`/staff-roles/${role.id}`]: { ...role, ...overrides, catalog } });

test("the Roles list counts permissions in plain words", async () => {
  const roles = [
    role,
    { ...role, id: id(21), name: "Desk and sales", permissions: ["members.read", "members.create"] },
    { ...role, id: id(22), name: "Empty", permissions: [] },
    { ...role, id: id(23), name: "Older", permissions: ["members.archive"] },
  ];
  const { text, paths } = await render("roles/page.tsx", { "/staff-roles": { items: roles, limit: 25, offset: 0, hasMore: false, catalog } });
  assert.match(text, /Front desk 1 permission View role/);
  assert.match(text, /Desk and sales 2 permissions View role/);
  assert.match(text, /Empty This role gives no access\./);
  assert.match(text, /This permission is no longer available/);
  assert.deepEqual(paths, ["/staff-roles"]);
});

test("a role shows its date and explains each permission without a claim about its staff", async () => {
  const { text, paths } = await roleDetail({ permissions: ["members.read", "members.create", "members.archive"] });
  assert.match(text, /Created 20\/10\/2026/);
  assert.match(text, /View members Available/);
  assert.match(text, /Add members Not available yet\. It gives no access for now\. Requires View members/);
  assert.match(text, /This permission is no longer available It gives no access\./);
  assert.doesNotMatch(text, /no staff member|nobody|assigned to this role here/i);
  assert.deepEqual(paths, [`/staff-roles/${role.id}`]);
});

test("a role without a permission says that it gives no access", async () => {
  const { text } = await roleDetail({ permissions: [] });
  assert.match(text, /This role gives no access\./);
});

test("an active staff member has no deactivation field and an immediate consequence in plain words", async () => {
  const { text, paths } = await render("staff/[staffMembershipId]/page.tsx", {
    [`/staff/${staff.id}`]: staff,
    "/staff-roles": { items: [role], limit: 100, offset: 0, hasMore: false, catalog },
  });
  assert.doesNotMatch(text, /Deactivated on|Not deactivated/);
  assert.match(text, /This person loses access to this gym immediately\. Their account, their access to other gyms and their history are kept\./);
  assert.match(text, /The new access applies immediately\./);
  assert.deepEqual(paths, [`/staff/${staff.id}`, "/staff-roles"]);
});

test("a deactivated staff member shows a readable date, and stays readable without a name or email", async () => {
  const { text } = await render("staff/[staffMembershipId]/page.tsx", {
    [`/staff/${staff.id}`]: { ...staff, displayName: null, contactEmail: null, status: "deactivated", revokedAt: "2026-11-18T08:00:00.000Z", siteIds: [] },
  });
  assert.match(text, /Deactivated on 18\/11\/2026/);
  assert.match(text, /Name unavailable/);
  assert.match(text, /Their access to this gym ended immediately\. Their account, their access to other gyms and their history are kept\./);
});
