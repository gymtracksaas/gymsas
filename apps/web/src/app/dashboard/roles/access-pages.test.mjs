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
  assert.match(text, /Front desk 1 autorisation Voir le rôle/);
  assert.match(text, /Desk and sales 2 autorisations Voir le rôle/);
  assert.match(text, /Empty Ce rôle ne donne aucun accès\./);
  assert.match(text, /Cette autorisation n’est plus disponible/);
  assert.deepEqual(paths, ["/staff-roles"]);
});

test("a role shows its date and explains each permission without a claim about its staff", async () => {
  const { text, paths } = await roleDetail({ permissions: ["members.read", "members.create", "members.archive"] });
  assert.match(text, /Créé le 20\/10\/2026/);
  assert.match(text, /Voir les membres Voir la liste et la fiche des membres des sites attribués\. Disponible/);
  assert.match(text, /Ajouter des membres Inscrire un nouveau membre sur un site attribué\. Pas encore disponible\. Elle ne donne aucun accès pour le moment\. Nécessite : Voir les membres/);
  assert.match(text, /Cette autorisation n’est plus disponible Elle ne donne aucun accès\./);
  assert.doesNotMatch(text, /aucune personne|personne n’a|attribué à ce rôle/i);
  assert.deepEqual(paths, [`/staff-roles/${role.id}`]);
});

test("a role without a permission says that it gives no access", async () => {
  const { text } = await roleDetail({ permissions: [] });
  assert.match(text, /Ce rôle ne donne aucun accès\./);
});

test("an active staff member has no deactivation field and an immediate consequence in plain words", async () => {
  const { text, paths } = await render("staff/[staffMembershipId]/page.tsx", {
    [`/staff/${staff.id}`]: staff,
    "/staff-roles": { items: [role], limit: 100, offset: 0, hasMore: false, catalog },
  });
  assert.doesNotMatch(text, /Désactivé le|Non désactivé/);
  assert.match(text, /Cette personne perd immédiatement l’accès à cette salle\. Son compte, son accès à d’autres salles et son historique sont conservés\./);
  assert.match(text, /Le nouvel accès s’applique immédiatement\./);
  assert.deepEqual(paths, [`/staff/${staff.id}`, "/staff-roles"]);
});

test("a deactivated staff member shows a readable date, and stays readable without a name or email", async () => {
  const { text } = await render("staff/[staffMembershipId]/page.tsx", {
    [`/staff/${staff.id}`]: { ...staff, displayName: null, contactEmail: null, status: "deactivated", revokedAt: "2026-11-18T08:00:00.000Z", siteIds: [] },
  });
  assert.match(text, /Désactivé le 18\/11\/2026/);
  assert.match(text, /Nom indisponible/);
  assert.match(text, /Son accès à cette salle a pris fin immédiatement\. Son compte, son accès à d’autres salles et son historique sont conservés\./);
});
