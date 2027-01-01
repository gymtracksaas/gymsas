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

const roleDenied = /Votre rôle ne (?:donne pas accès|permet pas de voir)/;
const screens = [
  ["members/page.tsx", "default", "Membres", roleDenied],
  ["members/[memberId]/page.tsx", "default", "Membres", roleDenied],
  ["members/[memberId]/edit/screen.tsx", "EditMemberScreen", "Membres", roleDenied],
  ["memberships/page.tsx", "default", "Abonnements", /Votre rôle ne permet pas de (?:voir|modifier|créer) (?:les|des) abonnements/],
  ["memberships/[membershipId]/page.tsx", "default", "Abonnements", /Votre rôle ne permet pas de (?:voir|modifier|créer) (?:les|des) abonnements/],
  ["memberships/[membershipId]/edit/screen.tsx", "EditMembershipScreen", "Abonnements", /Votre rôle ne permet pas de (?:voir|modifier|créer) (?:les|des) abonnements/],
  ["memberships/new/screen.tsx", "NewMembershipScreen", "Abonnements", /Votre rôle ne permet pas de (?:voir|modifier|créer) (?:les|des) abonnements/, { memberId: RECORD }],
  ["plans/page.tsx", "default", "Formules", roleDenied],
  ["plans/[planId]/page.tsx", "default", "Formules", roleDenied],
  ["deadlines/page.tsx", "default", "Échéances", roleDenied],
  ["payments/page.tsx", "default", "Caisse", roleDenied],
  ["sites/page.tsx", "default", "Sites", roleDenied],
  ["staff/page.tsx", "default", "Équipe", roleDenied],
  ["staff/[staffMembershipId]/page.tsx", "default", "Équipe", roleDenied],
  ["announcements/page.tsx", "default", "Annonces", roleDenied],
  ["messages/page.tsx", "default", "Messages WhatsApp", roleDenied],
  ["history/page.tsx", "default", "Historique", roleDenied],
  ["report/page.tsx", "default", "Rapport mensuel", roleDenied],
  ["report/list/page.tsx", "default", "Rapport mensuel", roleDenied, { month: "2026-08", number: "collected" }],
  ["roles/page.tsx", "default", "Rôles", roleDenied],
  ["roles/[roleId]/page.tsx", "default", "Rôles", roleDenied],
  ["roles/new/screen.tsx", "NewRoleScreen", "Rôles", roleDenied],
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
    assert.match(html, new RegExp(`<h1[^>]*>(?:${label} indisponible|Accès refusé)`));
    assert.doesNotMatch(html, /data-cleared/);
    assert.match(html, message);
    assert.doesNotMatch(html, /pas accès à cette salle|propriétaire/);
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
    assert.doesNotMatch(html, /data-shell|Votre rôle/);
    assert.ok(!paths.includes("/v1/me/context"), paths.join(" "));
  });
}

test("a registration outage keeps the menu behind the popup but clears a direct page and lost access", async () => {
  const register = (inDialog) => render("members/register/screen.tsx", "RegisterCollectScreen", {}, { inDialog });
  businessStatus = 503;
  const popup = await register(true);
  assert.match(popup, /Membres indisponibles/);
  assert.doesNotMatch(popup, /data-cleared/);
  assert.match(await register(false), /data-cleared/);
  businessStatus = 403;
  organizations = [otherGym];
  assert.match(await register(true), /data-cleared/);
});

test("a refused form dialog explains the refusal without a second workspace frame", async () => {
  const html = await render("members/[memberId]/edit/screen.tsx", "EditMemberScreen", {}, { inDialog: true });
  assert.match(html, roleDenied);
  assert.doesNotMatch(html, /data-shell|data-cleared/);
});
