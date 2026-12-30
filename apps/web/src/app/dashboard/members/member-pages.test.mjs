import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "staff@example.test" };
signInForPageRender(user);

const organization = {
  id: id(1),
  name: "Atlas Gym",
  role: "owner",
  status: "active",
  sites: [
    { id: id(2), name: "Centre", timezone: "Africa/Casablanca" },
    { id: id(3), name: "Marina", timezone: "Africa/Casablanca" },
  ],
  cashPinRequired: false,
  hasCashPin: false,
};
const member = (n, overrides = {}) => ({
  id: id(50 + n), organizationId: organization.id, siteId: id(2), memberCode: String(99 + n), memberNumber: `GT-${String(n).padStart(6, "0")}`,
  fullName: "Amine Demo", firstName: "Amine", lastName: "Demo", phone: "+212600000011", email: "amine@example.test", status: "active",
  createdAt: "2026-10-12T12:00:00.000Z", updatedAt: "2026-10-12T12:00:00.000Z", ...overrides,
});
const page = (items) => ({ items, limit: 25, offset: 0, hasMore: false });

async function render(file, responses, { name = "default", workspaceOrganization = organization, query = {}, ...props } = {}) {
  const paths = [];
  const queries = {};
  globalThis.fetch = async (url) => {
    const { pathname, searchParams } = new URL(String(url));
    paths.push(pathname);
    queries[pathname] = Object.fromEntries(searchParams);
    return Response.json({
      data: responses[pathname],
      workspace: { user, organization: workspaceOrganization, organizationCount: 1, platformAdmin: false },
    }, { headers: { "x-gymtrack-workspace": "selected" } });
  };
  const html = await renderDashboardFile(file, name, {
    ...props,
    params: Promise.resolve({ memberId: id(51) }),
    searchParams: Promise.resolve({ organization: organization.id, ...query }),
  });
  const text = html.split("<").map((part) => part.slice(part.indexOf(">") + 1)).join(" ").replace(/\s+/g, " ");
  return { html, text, paths, queries };
}

test("members with the same name are told apart by code, phone and site in one request", async () => {
  const { text, paths } = await render("members/page.tsx", {
    "/members": page([
      member(11),
      member(12, { siteId: id(3), phone: null }),
      member(1234567, { id: id(60), siteId: id(4), status: "inactive" }),
    ]),
  });
  assert.match(text, /Amine Demo 110 \+212600000011 · Centre Actif Voir le membre/);
  assert.match(text, /Amine Demo 111 Sans téléphone · Marina Actif Voir le membre/);
  assert.match(text, /Amine Demo 1234666 \+212600000011 · Ancien site autorisé Inactif Voir le membre/);
  assert.doesNotMatch(text, /amine@example\.test|GT-/);
  assert.deepEqual(paths, ["/members"]);
});

test("the member page shows the code beside the name and keeps its other details", async () => {
  const { text, paths } = await render("members/[memberId]/page.tsx", {
    [`/members/${id(51)}`]: member(1),
    "/memberships": page([]),
    "/membership-periods": page([]),
  });
  assert.match(text, /Amine Demo 100 Actif/);
  assert.doesNotMatch(text, /GT-/);
  assert.doesNotMatch(text, /assur/i);
  assert.match(text, /Téléphone \+212600000011 E-mail amine@example\.test Site Centre/);
  assert.deepEqual(paths.sort(), [`/members/${id(51)}`, "/membership-periods", "/memberships"]);
});

test("both pages show the old number when the API sends no code", async () => {
  const previous = member(1);
  delete previous.memberCode;
  const list = await render("members/page.tsx", { "/members": page([previous]) });
  assert.match(list.text, /Amine Demo GT-000001 \+212600000011 · Centre Actif Voir le membre/);
  const detail = await render("members/[memberId]/page.tsx", { [`/members/${id(51)}`]: previous, "/memberships": page([]), "/membership-periods": page([]) });
  assert.match(detail.text, /Amine Demo GT-000001 Actif/);
});

test("both pages work with an API that sends no member code or number", async () => {
  const previous = member(1);
  delete previous.memberCode;
  delete previous.memberNumber;
  const list = await render("members/page.tsx", { "/members": page([previous]) });
  assert.match(list.text, /Amine Demo \+212600000011 · Centre Actif Voir le membre/);
  const detail = await render("members/[memberId]/page.tsx", { [`/members/${id(51)}`]: previous, "/memberships": page([]), "/membership-periods": page([]) });
  assert.match(detail.text, /Amine Demo Actif/);
  for (const { text } of [list, detail]) assert.doesNotMatch(text, /GT-/);
});

const membership = (n, status, startDate, endDate, localDate = "2026-12-20") => ({
  id: id(70 + n), organizationId: organization.id, siteId: id(2), memberId: id(51), planId: id(5),
  startDate, endDate, status: "active", createdAt: "2026-10-12T12:00:00.000Z", updatedAt: "2026-10-12T12:00:00.000Z",
  validity: { status, localDate, timezone: "Africa/Casablanca", evaluatedAt: `${localDate}T12:00:00.000Z` },
  member: { id: id(51), fullName: "Amine Demo", firstName: "Amine", lastName: "Demo" }, plan: { id: id(5), name: "Mensuel" },
});
const period = (n, overrides = {}) => ({
  id: id(80 + n), membershipId: id(71), memberId: id(51), siteId: id(2), startsOn: "2026-12-01", endsOnExclusive: "2027-01-01",
  dueDate: "2026-12-01", priceMinor: "30000", state: "overdue", ...overrides,
});
const customOrganization = (permissions) => ({
  ...organization, role: "custom", customRole: { id: id(9), name: "Accueil", permissions },
});
const profile = (options) => render("members/[memberId]/screen.tsx", {
  [`/members/${id(51)}`]: member(1),
  "/memberships": page([membership(1, "active", "2026-12-01", "2026-12-31")]),
  "/membership-periods": { items: [period(1), period(2, { state: "paid", dueDate: "2026-11-01", startsOn: "2026-11-01", endsOnExclusive: "2026-12-01" })], limit: 12, offset: 0, hasMore: true },
}, { name: "MemberProfileScreen", ...options });
const count = (text, wanted) => text.split(wanted).length - 1;

test("the popup and the page show the same sections from the same reads", async () => {
  const [full, popup] = [await profile({ inDialog: false }), await profile({ inDialog: true })];
  for (const { text, paths, queries } of [full, popup]) {
    assert.deepEqual(paths.sort(), [`/members/${id(51)}`, "/membership-periods", "/memberships"]);
    assert.deepEqual(queries["/membership-periods"], { memberId: id(51), limit: "12", offset: "0" });
    assert.match(text, /Amine Demo 100 Actif/);
    assert.match(text, /300,00\sMAD Non payé Paiement dû le 01\/12\/2026 Encaisser Rappel WhatsApp/);
    assert.match(text, /300,00\sMAD Payé Paiement dû le 01\/11\/2026 Voir le reçu/);
    assert.match(text, /Paiements Voir les paiements/);
    assert.equal(count(text, "Rappel WhatsApp"), 2, "one overdue period and the latest membership");
    assert.match(text, /Page suivante/);
  }
  assert.match(full.text, /Retour aux membres/);
  assert.doesNotMatch(popup.text, /Retour aux membres/);
});

test("the page links of one section keep the place of the other", async () => {
  const { html } = await profile({ inDialog: true, query: { q: "Amine", periodOffset: "12" } });
  assert.match(html, /q=Amine&amp;periodOffset=24/);
  const { text, paths } = await profile({ query: { periodOffset: "x" } });
  assert.match(text, /Page de règlements invalide/);
  assert.ok(!paths.includes("/membership-periods"));
});

test("a role that only reads members gets three short texts, no other read and no action", async () => {
  const { text, paths } = await profile({ inDialog: true, workspaceOrganization: customOrganization(["members.read"]) });
  assert.deepEqual(paths, [`/members/${id(51)}`]);
  for (const refused of ["les abonnements de cette salle", "les règlements", "les paiements"]) {
    assert.match(text, new RegExp(`Votre rôle ne permet pas de voir ${refused}\\.`));
  }
  assert.doesNotMatch(text, /MAD|Modifier le membre|Créer un abonnement|Renouveler|Encaisser|Voir le reçu|Voir les paiements|Rappel WhatsApp/);
});

test("the cashier collects, renews and reminds without past payments, receipts or edition", async () => {
  const { text } = await profile({ inDialog: true, workspaceOrganization: customOrganization([
    "members.create", "members.read", "memberships.create", "memberships.read", "payments.collect", "periods.generate", "periods.read", "plans.read",
  ]) });
  for (const action of [/Renouveler/, /Encaisser/, /Rappel WhatsApp/]) assert.match(text, action);
  assert.match(text, /Votre rôle ne permet pas de voir les paiements\./);
  assert.doesNotMatch(text, /Voir les paiements|Voir le reçu|Modifier le membre/);
});

test("a read-only gym keeps its notice and shows no action", async () => {
  const { text } = await profile({ workspaceOrganization: { ...organization, status: "suspended" } });
  assert.match(text, /Cette salle est en lecture seule/);
  assert.doesNotMatch(text, /Modifier le membre|Créer un abonnement|Renouveler|Encaisser|Voir le reçu|Rappel WhatsApp/);
});

test("the page and the popup use one profile screen and links return to the right place", () => {
  const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const popup = source("../@formDialog/(.)members/[memberId]/page.tsx");
  assert.match(source("./[memberId]/page.tsx"), /<MemberProfileScreen params=\{params\} searchParams=\{searchParams\} \/>/);
  assert.match(popup, /<DashboardFormDialog title="Fiche du membre" record wide>/);
  assert.match(popup, /<MemberProfileScreen [^>]*inDialog \/>/);
  assert.match(source("./page.tsx"), /<RecordLink href=\{memberDetailHref\([^>]*scroll=\{false\}>/);
  for (const path of ["../memberships/_components/membership-list.tsx", "../memberships/[membershipId]/page.tsx"]) {
    assert.match(source(path), /\/dashboard\/members\/\$\{membership\.memberId\}`[^>]*scroll=\{false\}>/, path);
  }
  assert.match(source("./[memberId]/screen.tsx"), /inDialog \? "replace" : "document"/);
  const pagination = source("../../../components/pagination.tsx");
  assert.match(pagination, /replace: \{ replace: true, scroll: false \}/);
  assert.equal(pagination.match(/<Link \{\.\.\.mode\}/g)?.length, 4);
  assert.match(source("./_components/register-collect-form.tsx"), /replace=\{dismiss !== null\}\s+scroll=\{false\}/);
  assert.match(source("./_components/pending-registration-receipt.tsx"), /if \(dismiss\) router\.replace\(href, \{ scroll: false \}\)/);
  const edit = source("./[memberId]/edit/screen.tsx");
  assert.equal(edit.match(/<FormCancelLink fullPage/g)?.length, 2);
  assert.match(edit, /label: "Retour au membre", fullPage: true/);
});

test("the duplicate panel shows an end date only when the role may read it", async () => {
  const { DuplicateWarningPanel } = await import("./_components/duplicate-warning.tsx");
  const match = { id: id(51), memberCode: "124", fullName: "Karim Alaoui", firstName: "Karim", lastName: "Alaoui", siteId: id(2), siteName: "Centre", samePhone: true, sameName: false };
  const panel = (possible) => renderToStaticMarkup(createElement(DuplicateWarningPanel, {
    duplicates: [possible], organizationId: organization.id, pending: false, onCreate() {}, onEdit() {}, onOpenProfile() {},
  }));
  const hidden = panel(match);
  assert.match(hidden, /Karim Alaoui.*124.*Centre.*Même téléphone/);
  assert.doesNotMatch(hidden, /Nom très proche|abonnement/i);
  assert.ok(hidden.includes(`href="/dashboard/members/${id(51)}?organization=${organization.id}"`));
  assert.match(panel({ ...match, membershipEndDate: "2026-12-31" }), /Fin de l’abonnement : 31\/12\/2026/);
  assert.match(panel({ ...match, sameName: true, membershipEndDate: null }), /Nom très proche.*Aucun abonnement/);
});

test("another member starts with the same site and one submit runs at a time", () => {
  const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const form = source("./_components/member-form.tsx");
  assert.match(form, /sites\.some\(\(site\) => site\.id === keptSite\) \? keptSite : ""/);
  assert.match(form, /if \(pending \|\| unresolved \|\| inFlight\.current\) return;\s+inFlight\.current = true;/);
  assert.match(source("./_components/register-collect-form.tsx"), /sites\.find\(\(site\) => site\.id === keptSiteId\)/);
});

const moveFields = async (sites, toSiteId) => {
  const { MoveMemberFields } = await import("./_components/move-member-fields.tsx");
  return renderToStaticMarkup(createElement(MoveMemberFields, {
    fromSiteName: "Casa", sites, toSiteId, reason: "", disabled: false, onSite() {}, onReason() {},
  }));
};

test("the move popup names both sites, what follows the member and who loses the profile", async () => {
  const rabat = { id: id(3), name: "Rabat" };
  const single = await moveFields([rabat], rabat.id);
  assert.match(single, /Site actuel.*Casa.*Nouveau site.*Rabat/);
  assert.doesNotMatch(single, /<select/);
  assert.match(single, /Les paiements déjà reçus restent dans la caisse de Casa\./);
  assert.match(single, /Les prochains paiements et les montants impayés passent à Rabat\./);
  assert.match(single, /L’équipe de Casa ne verra plus ce profil, même si le membre s’y entraîne encore\./);
  assert.match(single, /Motif \(facultatif\).*maxLength="500"/);
  const several = await moveFields([rabat, { id: id(4), name: "Agdal" }], "");
  assert.match(several, /<select.*Choisir un site.*Rabat.*Agdal/);
  assert.match(several, /passent au nouveau site\./);
});

test("an uncertain move is sent again unchanged and a refused retry keeps the warning", async () => {
  const { moveNotice, nextMoveAttempt } = await import("./member-move.ts");
  let keys = 0;
  const createKey = () => `key-${++keys}`;
  const move = { fromSiteId: id(2), toSiteId: id(3), reason: "" };
  const first = nextMoveAttempt(null, move, createKey);
  assert.deepEqual(first, { key: "key-1", move, uncertain: false });
  const uncertain = { ...first, uncertain: true };
  assert.equal(nextMoveAttempt(uncertain, { ...move, toSiteId: id(4) }, createKey), uncertain);
  assert.equal(keys, 1);
  assert.equal(moveNotice({ ok: false, message: "Refus." }, first), "Refus.");
  assert.match(moveNotice({ ok: false, message: "Refus." }, uncertain), /^Refus\. Une tentative précédente a peut-être été enregistrée/);
  const dialog = readFileSync(new URL("./_components/move-member-dialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /if \(inFlight\.current \|\| !toSiteId\) return;\s+inFlight\.current = true;/);
});

test("the profile offers the move only to people who may do it, without another read", async () => {
  const mover = customOrganization(["members.read", "members.move"]);
  for (const [workspaceOrganization, offered] of [
    [organization, true], [mover, true], [{ ...mover, sites: organization.sites.slice(0, 1) }, false],
    [customOrganization(["members.read"]), false], [{ ...organization, role: "manager" }, false], [{ ...organization, status: "suspended" }, false],
  ]) {
    for (const inDialog of [false, true]) {
      const { text } = await profile({ inDialog, workspaceOrganization });
      assert.equal(/Changer de site/.test(text), offered, `${workspaceOrganization.role} ${inDialog}`);
    }
  }
  assert.deepEqual((await profile({ workspaceOrganization: mover })).paths, [`/members/${id(51)}`]);
});

test("the profile shows the confirmed reminders in the page and the popup without another read", async () => {
  const reminder = { id: id(90), kind: "overdue", language: "en", subjectDate: "2026-12-01", sentAt: "2020-01-05T09:00:00Z", sentByName: "Hamza" };
  const read = (reminders, inDialog) => render("members/[memberId]/screen.tsx", {
    [`/members/${id(51)}`]: { ...member(1), reminders }, "/memberships": page([]), "/membership-periods": { items: [], limit: 12, offset: 0, hasMore: false },
  }, { name: "MemberProfileScreen", inDialog });
  for (const inDialog of [false, true]) {
    const { text, paths, queries } = await read([reminder], inDialog);
    assert.match(text, /Derniers rappels Paiement à régler Paiement du 01\/12\/2026 · English Envoi confirmé par Hamza le 05\/01\/2020 à 10:00/);
    assert.deepEqual(queries[`/members/${id(51)}`], { include: "profile" });
    assert.equal(paths.length, 3);
    assert.match((await read([], inDialog)).text, /Derniers rappels Aucun rappel confirmé\./);
    assert.doesNotMatch((await read(null, inDialog)).text, /Derniers rappels/);
  }
});

const summary = (overrides = {}) => ({
  membershipId: id(71), membershipStatus: "active", membershipStartDate: "2026-12-01", membershipEndDate: "2026-12-31", membershipEnded: false,
  payment: "paid", dueMembershipId: null, duePeriodId: null, dueAmountMinor: null, ...overrides,
});
const unpaid = summary({ payment: "unpaid", dueMembershipId: id(71), duePeriodId: id(81), dueAmountMinor: "20000" });

test("the list and the profile use the same payment words, dates and main action", async () => {
  const cases = [
    [null, "Sans abonnement", "Ajouter un abonnement"],
    [unpaid, "Non payé · 200,00 MAD Valable jusqu’au 31/12/2026", "Encaisser"],
    [summary(), "Payé Valable jusqu’au 31/12/2026", "Renouveler"],
    [summary({ payment: "free", membershipEnded: true }), "Gratuit Expiré le 31/12/2026", "Renouveler"],
    [summary({ payment: "unrecorded" }), "Règlement non enregistré Du 01/12/2026 au 31/12/2026", "Encaisser ou Non payé"],
  ];
  for (const [membershipSummary, words, action] of cases) {
    const list = await render("members/page.tsx", { "/members": page([member(1, { membershipSummary })]) });
    assert.ok(list.text.includes(`${words} ${action}`), `${words}: ${list.text}`);
    assert.deepEqual(list.paths, ["/members"]);
    assert.equal(list.queries["/members"].include, "membership-summary");
    const { text } = await render("members/[memberId]/screen.tsx", {
      [`/members/${id(51)}`]: member(1, { membershipSummary }), "/memberships": page([]), "/membership-periods": { items: [], limit: 12, offset: 0, hasMore: false },
    }, { name: "MemberProfileScreen" });
    const section = text.slice(text.indexOf("Abonnement et paiement"), text.indexOf("Abonnements"));
    for (const part of [words.split(/ (?=Valable|Expiré|Du )/)[0], action]) assert.ok(section.includes(part), `${part}: ${section}`);
    assert.equal(section.includes("Annuler cet abonnement non payé"), membershipSummary === unpaid);
  }
});

test("a manager may collect an unpaid membership but never cancel it, and a hidden summary stays hidden", async () => {
  const manager = { ...organization, role: "manager" };
  const responses = { [`/members/${id(51)}`]: member(1, { membershipSummary: unpaid }), "/memberships": page([]), "/membership-periods": { items: [], limit: 12, offset: 0, hasMore: false } };
  const { text } = await render("members/[memberId]/screen.tsx", responses, { name: "MemberProfileScreen", workspaceOrganization: manager });
  assert.match(text, /Encaisser/);
  assert.doesNotMatch(text, /Annuler cet abonnement non payé/);
  const list = await render("members/page.tsx", { "/members": page([member(1)]) }, { workspaceOrganization: customOrganization(["members.read"]) });
  assert.doesNotMatch(list.text, /Sans abonnement|Non payé|Payé/);
});

const archivedAt = "2026-12-28T13:00:00.000Z";

test("the profile offers the archive only to people who may do it, without another read", async () => {
  const keeper = customOrganization(["members.read", "members.archive"]);
  for (const [workspaceOrganization, offered] of [
    [organization, true], [keeper, true], [customOrganization(["members.read"]), false],
    [{ ...organization, role: "manager" }, false], [{ ...organization, status: "suspended" }, false],
  ]) {
    for (const inDialog of [false, true]) {
      const { text } = await profile({ inDialog, workspaceOrganization });
      assert.equal(/Archiver/.test(text), offered, `${workspaceOrganization.role} ${inDialog}`);
      assert.doesNotMatch(text, /Réactiver|Archivé le/);
    }
  }
  assert.deepEqual((await profile({ workspaceOrganization: keeper })).paths, [`/members/${id(51)}`]);
});

test("an archived profile keeps its records and the payment, and offers no renewal, membership or reminder", async () => {
  const { text } = await render("members/[memberId]/screen.tsx", {
    [`/members/${id(51)}`]: member(1, { archivedAt, membershipSummary: unpaid }),
    "/memberships": page([membership(1, "active", "2026-12-01", "2026-12-31")]),
    "/membership-periods": { items: [period(1)], limit: 12, offset: 0, hasMore: false },
  }, { name: "MemberProfileScreen" });
  assert.match(text, /Archivé le 28\/12\/2026/);
  assert.match(text, /Réactiver/);
  assert.match(text, /Encaisser/);
  assert.match(text, /Modifier le membre/);
  assert.match(text, /Mensuel/);
  assert.doesNotMatch(text, /Archiver|Renouveler|Créer un abonnement|Ajouter un abonnement|Rappel WhatsApp/);
});

test("the Members page lists the archives only when asked, in one request", async () => {
  const usual = await render("members/page.tsx", { "/members": page([member(11)]) });
  assert.equal(usual.queries["/members"].archived, undefined);
  assert.match(usual.text, /Archivés/);
  const { text, paths, queries } = await render("members/page.tsx", {
    "/members": page([member(11, { archivedAt, membershipSummary: summary() })]),
  }, { query: { status: "archived" } });
  assert.deepEqual(paths, ["/members"]);
  assert.equal(queries["/members"].archived, "true");
  assert.equal(queries["/members"].status, undefined);
  assert.match(text, /Archivé le 28\/12\/2026 Voir le membre/);
  assert.doesNotMatch(text, /Renouveler|Ajouter un abonnement/);
});

test("the archive dialog sends one request at a time and keeps the warning after an uncertain answer", () => {
  const dialog = readFileSync(new URL("./_components/archive-member-dialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /if \(inFlight\.current\) return;\s+inFlight\.current = true;/);
  assert.match(dialog, /setNotice\(moveNotice\(result, \{ uncertain \}\)\)/);
});

test("the Members coverage filter is offered only to roles that read summaries and stays in one request", async () => {
  const owner = await render("members/page.tsx", {
    "/members": page([member(1, { membershipSummary: summary() })]),
  }, { query: { coverage: "none" } });
  assert.deepEqual(owner.paths, ["/members"]);
  assert.equal(owner.queries["/members"].coverage, "none");
  assert.match(owner.html, /name="coverage"/);
  assert.match(owner.text, /Abonnement Tous Sans abonnement/);
  assert.match(owner.text, /Donner une formule/);
  assert.doesNotMatch(owner.html, /type="checkbox"/);

  const manager = await render("members/page.tsx", {
    "/members": page([member(1, { membershipSummary: summary() })]),
  }, { workspaceOrganization: { ...organization, role: "manager" }, query: { coverage: "none" } });
  assert.equal(manager.queries["/members"].coverage, "none");
  assert.match(manager.html, /name="coverage"/);
  assert.doesNotMatch(manager.text, /Donner une formule/);

  const reader = await render("members/page.tsx", { "/members": page([member(1)]) }, {
    workspaceOrganization: customOrganization(["members.read"]),
  });
  assert.doesNotMatch(reader.html, /name="coverage"/);
  assert.doesNotMatch(reader.text, /Donner une formule/);

  const archived = await render("members/page.tsx", {
    "/members": page([member(11, { archivedAt, membershipSummary: summary() })]),
  }, { query: { status: "archived" } });
  assert.equal(archived.queries["/members"].archived, "true");
  assert.match(archived.html, /name="coverage"/);
  assert.doesNotMatch(archived.text, /Donner une formule/);

  const suspended = await render("members/page.tsx", {
    "/members": page([member(1, { membershipSummary: summary() })]),
  }, { workspaceOrganization: { ...organization, status: "suspended" } });
  assert.match(suspended.html, /name="coverage"/);
  assert.doesNotMatch(suspended.text, /Donner une formule/);

  const forged = await render("members/page.tsx", { "/members": page([]) }, { query: { coverage: "all" } });
  assert.deepEqual(forged.paths, []);
  assert.match(forged.text, /Vérifiez les informations du membre, puis réessayez/);
});

test("collecting fees or insurance marks the other open screens as changed only after a payment", () => {
  for (const file of ["collect-fees.tsx", "collect-insurance.tsx"]) {
    const source = readFileSync(new URL(`./_components/${file}`, import.meta.url), "utf8");
    assert.match(source, /if \("receipt" in result\.data\) markDashboardDataChanged\(\{ sessionRevision: currentSessionRevision\(\), organizationId \}\);/);
    assert.equal(source.match(/markDashboardDataChanged\(/g).length, 1);
  }
});

test("the coverage selection and dialog keep the agreed controls, texts and single refresh", () => {
  const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const selection = source("./_components/coverage-selection.tsx");
  const dialog = source("./_components/coverage-batch-dialog.tsx");
  const coverage = source("./coverage-batch.ts");
  const pageSource = source("./page.tsx");
  assert.match(pageSource, /<CoverageSelectionProvider key=\{organizationId\}/);
  assert.match(selection, /sameCoverageFilter\(selection\.filter, filter\)/);
  assert.match(selection, /aria-label=\{`Sélectionner \$\{name\}`\}/);
  assert.match(selection, /relative z-10 flex min-h-11 min-w-11/);
  assert.match(selection, /Tout sélectionner dans ce filtre/);
  assert.match(selection, /disabled=\{searchTooShort\}/);
  assert.match(selection, /Écrivez au moins 2 caractères pour tout sélectionner\./);
  assert.equal(selection.match(/router\.refresh\(\)/g)?.length, 1);
  assert.doesNotMatch(selection, /markDashboardDataChanged/);
  assert.match(dialog, /markDashboardDataChanged\(\{ sessionRevision: currentSessionRevision\(\), organizationId \}\)/);
  assert.match(selection, /if \(refresh\) router\.refresh\(\)/);
  assert.match(coverage, /Vous pouvez sélectionner au maximum 500 membres\./);
  assert.match(coverage, /Ces membres seront marqués comme déjà payés en dehors de GymTrack\. Aucun paiement ni impayé n’est créé\./);
  assert.match(coverage, /La liste a changé\. Vérifiez avant de confirmer\./);
  assert.match(pageSource, /member\.archivedAt \? null : <CoverageSelectMember/);
  assert.match(pageSource, /canAssignCoverageBatch\(organization\) && status !== "archived"/);
  assert.match(dialog, /COVERAGE_DISCLAIMER/);
  assert.match(dialog, /COVERAGE_CHANGED_MESSAGE/);
  assert.match(dialog, /min=\{today \|\| undefined\}/);
  assert.doesNotMatch(dialog, /max=/);
  assert.match(dialog, /Vérifier le résultat/);
  assert.match(dialog, /coverageConfirmLabel\(preview\.change\.length\)/);
});

test("a search result mentions insurance only when the API reports one", async () => {
  const { id: memberId, siteId, fullName, firstName, lastName, memberCode, memberNumber, phone, status } = member(1);
  const item = {
    member: { id: memberId, siteId, fullName, firstName, lastName, memberCode, memberNumber, phone, status, archivedAt: null },
    siteName: "Centre", matchReason: "name", membershipSummary: null, canMessage: false, canEditPhone: false, canAddMembership: false,
  };
  const row = (extra) => renderDashboardFile("_components/member-search/member-search-row.tsx", "MemberSearchRow", {
    item: { ...item, ...extra }, onLeave: () => undefined, onPhoneSaved: () => undefined, organizationId: organization.id,
  });
  assert.doesNotMatch(await row({}), /assur/i);
  assert.match(await row({ insuranceSummary: { status: "unpaid", endsOn: null } }), /Non assurée aujourd’hui/);
});

test("the insurance filter and collection appear only when the API says insurance is on or due", async () => {
  const list = (extra, query) => render("members/page.tsx", { "/members": { ...page([member(1)]), ...extra } }, { query });
  assert.doesNotMatch((await list({})).text, /assurance/i);
  assert.match((await list({ insuranceEnabled: true })).text, /Assurance Tous À renouveler \/ non payée/);
  const filtered = await list({}, { insurance: "due" });
  assert.match(filtered.text, /À renouveler \/ non payée/);
  assert.equal(filtered.queries["/members"].insurance, "due");

  const profile = async (insuranceDue) => (await render("members/[memberId]/page.tsx", {
    [`/members/${id(51)}`]: member(1, {
      insuranceSummary: { status: "paid", endsOn: "2027-01-10", nextStartsOn: null }, insuranceHistory: { items: [], nextAfterId: null }, ...insuranceDue,
    }),
    "/memberships": page([]), "/membership-periods": page([]),
  })).text;
  assert.match(await profile({ insuranceDue: true }), /Encaisser l’assurance/);
  const chained = await profile({ insuranceSummary: { status: "paid", endsOn: "2027-01-10", nextStartsOn: "2027-01-11" } });
  assert.match(chained, /Assurée jusqu’au 10\/01\/2027 Prochaine assurance dès le (?:<!-- -->)?\s*11\/01\/2027/);
  assert.doesNotMatch(await profile({}), /Encaisser l’assurance/);
});

test("the paid insurance history appears on a profile with no extra API request", async () => {
  const data = member(1, {
    insuranceSummary: { status: "lifetime", endsOn: null },
    insuranceHistory: { items: [{ id: id(99), kind: "once", startsOn: "2026-12-01", endsOn: null, cancelled: false, paymentId: id(98), priceMinor: "10000" }], nextAfterId: null },
  });
  const { text, paths } = await render("members/[memberId]/page.tsx", { [`/members/${id(51)}`]: data, "/memberships": page([]), "/membership-periods": page([]) });
  assert.match(text, /Assurée à vie/);
  assert.match(text, /Une seule fois/);
  assert.match(text, /100,00/);
  assert.deepEqual(paths.sort(), [`/members/${id(51)}`, "/membership-periods", "/memberships"]);
});
