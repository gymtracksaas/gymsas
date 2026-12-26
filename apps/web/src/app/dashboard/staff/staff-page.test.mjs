import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);
const { createStaffAction } = await import("./actions.ts");

const owner = {
  id: id(1),
  name: "Atlas Gym",
  role: "owner",
  status: "active",
  sites: [2, 3, 4].map((n) => ({ id: id(n), name: `Site ${n}`, timezone: "Africa/Casablanca" })),
  cashPinRequired: false,
  hasCashPin: false,
};
const person = (n, overrides) => ({
  id: id(n),
  organizationId: owner.id,
  authUserId: id(n + 100),
  displayName: `Person ${n}`,
  contactEmail: `person-${n}@example.test`,
  customRoleId: id(9),
  customRoleName: "Front desk",
  assignmentRevision: 1,
  role: null,
  status: "active",
  revokedAt: null,
  siteIds: [id(2)],
  createdAt: "2026-10-12T12:00:00.000Z",
  ...overrides,
});

async function staffPage(items, { organization = owner, hasMore = false, offset } = {}) {
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(new URL(String(url)));
    return Response.json({
      data: { items, limit: 25, offset: offset ?? 0, hasMore },
      workspace: { user, organization, organizationCount: 1, platformAdmin: false },
    }, { headers: { "x-gymtrack-workspace": "selected" } });
  };
  const html = await renderDashboardFile("staff/page.tsx", "default", {
    searchParams: Promise.resolve({ organization: organization.id, ...(offset ? { offset: String(offset) } : {}) }),
  });
  assert.deepEqual(requests.map(({ pathname, search }) => pathname + search), [`/staff?limit=25&offset=${offset ?? 0}&excludeOwner=true`]);
  return html;
}

const text = (html) => html.replaceAll("<!-- -->", "").split("<")
  .map((piece) => piece.slice(piece.indexOf(">") + 1).trim()).filter(Boolean).join(" | ");
const rows = (html) => html.split("<li").slice(1).map((part) => part.split("</li>")[0]);
const count = (html, label) => text(html).split(" | ").filter((part) => part === label).length;

test("Staff shows the team first, then Code de caisse, with one read and no permanent form", async () => {
  const html = await staffPage([person(21), person(22)]);
  const order = ["Équipe", "Ajouter une personne", "Person 21", "Person 22", "Code de caisse"].map((label) => text(html).indexOf(label));
  assert.deepEqual(order, order.toSorted((left, right) => left - right));
  assert.ok(order.every((position) => position >= 0));
  assert.equal(count(html, "Ajouter une personne"), 1);
  assert.doesNotMatch(html, /<form|name="displayName"|Créer le compte/);
  assert.match(text(html), /Résultats 1–2/);
});

test("each row is one link with the name, role, first site names and state", async () => {
  const html = await staffPage([
    person(21, { siteIds: [id(2), id(3), id(4)] }),
    person(22, { role: "manager", customRoleId: null, customRoleName: null, siteIds: [] }),
    person(23, { status: "deactivated", revokedAt: "2026-10-18T08:00:00.000Z", siteIds: [] }),
    person(24, { displayName: "Person 21" }),
    person(25, { displayName: null }),
  ]);
  const listed = rows(html);
  assert.deepEqual(listed.map(text), [
    "Person 21 | person-21@example.test | Front desk · Site 2, Site 3 +1 | Actif",
    "Person 22 | Manager · Aucun accès à un site | Actif",
    "Person 23 | Front desk · Aucun accès à un site | Désactivé",
    "Person 21 | person-24@example.test | Front desk · Site 2 | Actif",
    "Nom indisponible | person-25@example.test | Front desk · Site 2 | Actif",
  ]);
  listed.forEach((row, index) => {
    assert.equal(row.split("<a ").length - 1, 1, "one target per row");
    assert.ok(row.includes(`href="/dashboard/staff/${id(21 + index)}?organization=${owner.id}"`));
  });
});

test("an owner alone sees the explanation and Ajouter une personne, without an empty page range", async () => {
  const html = await staffPage([]);
  assert.match(text(html), /Aucune personne dans l’équipe \| Ajoutez les personnes qui travaillent dans cette salle/);
  assert.equal(count(html, "Ajouter une personne"), 2, "in the header and in the explanation");
  assert.doesNotMatch(text(html), /Résultats/);
  assert.match(text(html), /Code de caisse/);
});

test("a read-only gym lists the team without Ajouter une personne or the Code de caisse change", async () => {
  const html = await staffPage([person(21)], { organization: { ...owner, status: "suspended" } });
  assert.match(text(html), /Cette salle est en lecture seule/);
  assert.match(text(html), /Person 21/);
  assert.doesNotMatch(text(html), /Ajouter une personne|Code de caisse/);
});

test("a full page and later pages keep an exact range", async () => {
  const full = Array.from({ length: 25 }, (_, index) => person(200 + index));
  const only = await staffPage(full);
  assert.match(text(only), /Résultats 1–25/);
  assert.doesNotMatch(text(only), /Page suivante/);
  const second = await staffPage([person(21)], { offset: 25 });
  assert.match(text(second), /Page précédente \| Résultats 26–26/);
});

test("the person page returns to the team and exposes the role and every site to the unsaved-changes check", async () => {
  const role = (n, name) => ({ id: id(n), organizationId: owner.id, name, catalogVersion: 7, permissions: [], createdAt: "2026-10-20T09:00:00.000Z" });
  const data = {
    [`/staff/${id(21)}`]: person(21),
    "/staff-roles": { items: [role(9, "Front desk"), role(8, "Coach")], limit: 100, offset: 0, hasMore: false, catalog: { catalogVersion: 7, items: [] } },
  };
  globalThis.fetch = async (url) => Response.json({
    data: data[new URL(String(url)).pathname],
    workspace: { user, organization: owner, organizationCount: 1, platformAdmin: false },
  }, { headers: { "x-gymtrack-workspace": "selected" } });
  const html = await renderDashboardFile("staff/[staffMembershipId]/page.tsx", "default", {
    params: Promise.resolve({ staffMembershipId: id(21) }),
    searchParams: Promise.resolve({ organization: owner.id }),
  });
  assert.equal(count(html, "Retour à l’équipe"), 1);

  assert.match(html, /<select[^>]*name="customRoleId"/);
  for (const site of owner.sites) {
    assert.match(html, new RegExp(`<input(?=[^>]*name="siteIds")(?=[^>]*value="${site.id}")`));
  }
});

const entry = (overrides = {}) => {
  const data = new FormData();
  const values = {
    organizationId: owner.id, idempotencyKey: "synthetic-staff-key-0001",
    displayName: "Sara Demo", email: "sara@example.test", customRoleId: id(9), siteIds: id(2), ...overrides,
  };
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
};

test("a refused field is named, keeps every value and sends nothing", async () => {
  globalThis.fetch = async () => { throw new Error("nothing may be sent"); };
  for (const [overrides, field] of [
    [{ displayName: "   " }, "displayName"],
    [{ email: "sara@example" }, "email"],
    [{ email: `${"a".repeat(250)}@example.test` }, "email"],
    [{ customRoleId: "" }, "customRoleId"],
  ]) {
    const state = await createStaffAction({ message: null }, entry(overrides));
    assert.equal(state.field, field);
    assert.ok(state.message);
    assert.equal(state.created, undefined);
    assert.equal(state.idempotencyKey, "synthetic-staff-key-0001");
    assert.deepEqual(state.siteIds, [id(2)]);
    for (const name of ["displayName", "email", "customRoleId"]) {
      assert.equal(state[name], (overrides[name] ?? entry().get(name)).trim());
    }
  }
});

test("a retry after an unknown result reuses the same key", async () => {
  const keys = [];
  globalThis.fetch = async (_url, init) => {
    keys.push(new Headers(init.headers).get("idempotency-key"));
    if (keys.length === 1) throw new TypeError("connection lost");
    return Response.json({ operationId: id(99), status: "provisioned" }, { status: 201 });
  };
  const unknown = await createStaffAction({ message: null }, entry());
  assert.equal(unknown.outcomeUnknown, true);
  assert.equal(unknown.field, undefined);
  const retried = await createStaffAction(unknown, entry({ idempotencyKey: unknown.idempotencyKey }));
  assert.deepEqual(retried.created, { displayName: "Sara Demo", email: "sara@example.test", customRoleId: id(9), siteIds: [id(2)] });
  assert.deepEqual(keys, ["synthetic-staff-key-0001", "synthetic-staff-key-0001"]);
});
