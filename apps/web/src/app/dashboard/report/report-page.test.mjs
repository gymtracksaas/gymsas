import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";
import { answerReportFile } from "./file/file-request.ts";
import { changePercent, currentMonth, monthBefore, monthChoices, parseMonthlyReport, parseReportList, reportFileFailure } from "./contracts.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);

const organization = {
  id: id(1), name: "Atlas Gym", role: "owner", status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }, { id: id(3), name: "Gare", timezone: "Africa/Casablanca" }],
  cashPinRequired: false, hasCashPin: false,
};
const money = (count, amountMinor) => ({ count, amountMinor });
const numbers = (overrides = {}) => ({
  collected: { amountMinor: "0", paid: money(0, "0"), cancelled: money(0, "0") },
  membershipsMinor: "0", insurance: money(0, "0"), fees: { amountMinor: "0", items: [] }, offers: [],
  cashReturned: money(0, "0"), cashToReturn: money(0, "0"), unpaid: money(0, "0"), unpaidArchived: money(0, "0"),
  registrations: 0, importedMembers: 0, renewals: 0, plans: [], returns: 0,
  departures: { count: 0, reasons: [] }, automaticArchives: 0, cashDifferences: money(0, "0"), ...overrides,
});
const plan = (n, name, count, amountMinor) => ({ id: id(n), name, count, amountMinor });
const busy = numbers({
  collected: { amountMinor: "150000", paid: money(4, "170000"), cancelled: money(1, "-20000") },
  registrations: 6, offers: [plan(40, "Rentrée", 2, "-5000")],
  plans: [plan(30, "Musculation", 5, "120000"), plan(31, "Cardio", 2, "30000")],
  departures: { count: 1, reasons: [{ reason: "price", count: 1 }] },
});
const quiet = numbers({
  collected: { amountMinor: "100000", paid: money(2, "100000"), cancelled: money(0, "0") },
  plans: [plan(30, "Musculation", 4, "100000")], returns: null,
});
const report = ({ total = busy, previous = quiet, site = total, previousSite = previous, days = null, ...overrides } = {}) => ({
  month: "2026-11", finished: days === null, hasInsurance: false, total, sites: [{ id: id(2), report: site }],
  previous: { month: "2026-10", days, total: previous, sites: [{ id: id(2), report: previousSite }] }, ...overrides,
});

async function render(file, params, data, status = 200) {
  const requests = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname === "/v1/me/context") return Response.json({ user, organizations: [organization], platformAdmin: false });
    if (status !== 200) return Response.json({ code: "SERVICE_UNAVAILABLE" }, { status });
    return Response.json({ data, workspace: { user, organization, organizationCount: 1, platformAdmin: false } },
      { headers: { "x-gymtrack-workspace": "selected" } });
  };
  const html = await renderDashboardFile(file, "default", { searchParams: Promise.resolve({ organization: organization.id, ...params }) });
  const text = html.split("<").map((part) => part.slice(part.indexOf(">") + 1)).join(" ").replace(/[ \n\u00a0\u202f]+/g, " ");
  const links = [...html.matchAll(/<a[^>]*href="([^"]*)"/g)].map((match) => match[1].replaceAll("&amp;", "&"));
  return { html, text, links, requests };
}
const query = (href) => Object.fromEntries(new URL(href, "https://example.test").searchParams);

test("the report opens on the last complete month with one request", async () => {
  const { text, html, requests } = await render("report/page.tsx", {}, report());
  assert.deepEqual(requests, [`/monthly-report?month=${monthBefore(currentMonth())}`]);
  assert.match(html, /<h1[^>]*>Rapport mensuel<\/h1>/);
  assert.match(text, /« Avant » est le mois entier d’avant : octobre 2026/);
  assert.doesNotMatch(text, /Mois en cours|[0-9a-f]{8}-[0-9a-f]{4}-/);
});

test("each number shows its change, or none when the month before has no data", async () => {
  const { text } = await render("report/page.tsx", { month: "2026-11" }, report());
  assert.match(text, /\+50 % · avant : /);
  assert.match(text, /Inscriptions 6 avant : 0/);
  assert.match(text, /Retours 0 avant : non disponible/);
  assert.equal((text.match(/Infinity|NaN/g) ?? []).length, 0);
});

test("plans keep their order and show both months", async () => {
  const { html } = await render("report/page.tsx", { month: "2026-11" }, report({ previous: numbers({ plans: [plan(32, "Yoga", 3, "9000")] }) }));
  const names = [...html.matchAll(/<th scope="row"[^>]*>([^<]*)</g)].map((match) => match[1]);
  assert.deepEqual(names.slice(0, 3), ["Musculation", "Cardio", "Yoga"]);
});

test("every link keeps the month and the site", async () => {
  const { links } = await render("report/page.tsx", { month: "2026-11", siteId: id(2) }, report());
  const lists = links.filter((href) => href.startsWith("/dashboard/report/list")).map(query);
  assert.ok(lists.length > 15);
  for (const params of lists) {
    assert.equal(params.month, "2026-11");
    assert.equal(params.siteId, id(2));
    assert.equal(params.organization, organization.id);
  }
  assert.ok(lists.some(({ number, item }) => number === "plans" && item === id(30)));
  assert.ok(lists.some(({ number, item }) => number === "memberships" && item === id(30)));
  assert.ok(lists.some(({ number, item }) => number === "departures" && item === "price"));
});

test("a running month is named and compared with the same days", async () => {
  const { text } = await render("report/page.tsx", { month: "2026-11" }, report({ days: 12 }));
  assert.match(text, /Mois en cours/);
  assert.match(text, /seulement les 12 premiers jours d’octobre 2026/);
});

test("insurance is hidden for a gym without it and kept when a month has an amount", async () => {
  const insurance = (html) => /Assurance : /.test(html);
  assert.equal(insurance((await render("report/page.tsx", {}, report())).html), false);
  assert.equal(insurance((await render("report/page.tsx", {}, report({ hasInsurance: true }))).html), true);
  assert.equal(insurance((await render("report/page.tsx", {}, report({ previous: numbers({ insurance: money(1, "5000") }) }))).html), true);
});

test("missing, empty, unknown and failed reports say so", async () => {
  const missing = await render("report/page.tsx", {}, report({ total: numbers({ registrations: 1, unpaid: null, departures: null }) }));
  assert.match(missing.text, /Impayés Non disponible/);
  const empty = await render("report/page.tsx", {}, report({ total: numbers(), previous: numbers() }));
  assert.match(empty.text, /Aucune activité/);
  const wrong = await render("report/page.tsx", { month: "2026-13" }, report());
  assert.deepEqual(wrong.requests, []);
  assert.match(wrong.text, /Rapport indisponible/);
  const site = await render("report/page.tsx", { siteId: id(9) }, report());
  assert.match(site.text, /Rapport indisponible/);
  const failed = await render("report/page.tsx", { month: "2026-11" }, {}, 503);
  assert.match(failed.text, /Le mois et le site sont conservés.*Réessayer/);
});

const line = (overrides = {}) => ({
  sourceId: id(50), metric: "paid", siteId: id(2), occurredAt: "2026-11-05T10:00:00.000Z", itemId: null, label: null,
  amountMinor: "20000", member: { id: id(60), name: "Amina B", code: "124" }, person: null, ...overrides,
});
const list = (items, overrides = {}) => ({
  month: "2026-11", available: true, lines: items.length, count: items.length, amountMinor: "0", offset: 0, limit: 50, items, ...overrides,
});

test("a list shows its lines and total with one request and returns to the same report", async () => {
  const params = { month: "2026-11", number: "collected", siteId: id(2) };
  const { text, links, requests } = await render("report/list/page.tsx", params,
    list([line(), line({ sourceId: id(51), metric: "cancelled", amountMinor: "-5000" })], { amountMinor: "15000", lines: 120 }));
  assert.equal(requests.length, 1);
  assert.deepEqual(query(requests[0]), params);
  assert.match(text, /novembre 2026 · Centre/);
  assert.match(text, /120 lignes · total/);
  assert.match(text, /Annulation d’un paiement/);
  assert.match(text, /1 à 2 sur 120/);
  const back = links.find((href) => href.startsWith("/dashboard/report?") && query(href).month);
  assert.deepEqual(query(back), { month: "2026-11", siteId: id(2), organization: organization.id });
  const next = links.find((href) => href.startsWith("/dashboard/report/list"));
  assert.deepEqual(query(next), { ...params, offset: "50", organization: organization.id });
  assert.ok(links.includes(`/dashboard/members/${id(60)}?organization=${organization.id}`));
});

test("lists name the plan, the reason and the cashier, and count lines without money", async () => {
  const plans = await render("report/list/page.tsx", { month: "2026-11", number: "plans", item: id(30) }, list([line({ metric: "plan", itemId: id(30), label: "Musculation" })]));
  assert.match(plans.html, /<h1[^>]*>Abonnements vendus : Musculation<\/h1>/);
  assert.doesNotMatch(plans.text, /Montant|total/);
  const left = await render("report/list/page.tsx", { month: "2026-11", number: "departures" }, list([line({ metric: "departure", itemId: "moved" })]));
  assert.match(left.text, /Départ : Déménagement/);
  const cash = await render("report/list/page.tsx", { month: "2026-11", number: "cash-differences" }, list([line({ metric: "cash_difference", member: null, person: "Karim", amountMinor: "-500" })]));
  assert.match(cash.text, /Il manquait de l’argent · caisse de Karim/);
});

test("empty, unavailable and invalid lists say so", async () => {
  const params = { month: "2026-11", number: "returns" };
  assert.match((await render("report/list/page.tsx", params, list([]))).text, /Aucune ligne/);
  assert.match((await render("report/list/page.tsx", params, list([], { available: false }))).text, /Non disponible/);
  for (const wrong of [{ number: "salary" }, { month: "x" }, { offset: "-1" }]) {
    const { requests, text } = await render("report/list/page.tsx", { ...params, ...wrong }, list([]));
    assert.deepEqual(requests, []);
    assert.match(text, /Rapport indisponible/);
  }
});

test("percentages are rounded and never invented", () => {
  const plain = (value) => value?.replaceAll("\u00a0", " ") ?? null;
  assert.equal(plain(changePercent("15", "10")), "+50 %");
  assert.equal(plain(changePercent(1, 3)), "\u221267 %");
  assert.equal(plain(changePercent(0, 3)), "\u2212100 %");
  assert.equal(plain(changePercent("10", "10")), "Stable");
  assert.equal(plain(changePercent("100001", "100000")), "Moins de 1 % de plus");
  assert.equal(changePercent("5", "0"), null);
  assert.equal(changePercent("5", "-5"), null);
  assert.equal(changePercent("-5", "5"), null);
});

test("months follow Morocco time and keep an older selected month", () => {
  assert.equal(currentMonth(new Date("2026-06-30T23:30:00Z")), "2026-07");
  assert.equal(monthBefore("2027-01"), "2026-12");
  const now = new Date("2026-12-15T12:00:00Z");
  assert.equal(monthChoices("2026-11", now).length, 24);
  assert.equal(monthChoices("2023-02", now).at(-1), "2023-02");
});

test("an unexpected answer is refused", () => {
  assert.throws(() => parseMonthlyReport(report({ total: numbers({ registrations: -1 }) })));
  assert.throws(() => parseReportList(list([line({ amountMinor: 200 })])));
});

test("the screen offers both files", async () => {
  const { html } = await render("report/page.tsx", { month: "2026-11", siteId: id(2) }, report());
  assert.match(html, /aria-label="Télécharger en PDF"/);
  assert.match(html, /aria-label="Télécharger en CSV"/);
});

const post = (body) => new Request("https://app.example.test/dashboard/report/file", { method: "POST", body: JSON.stringify(body) });
const choice = { organizationId: organization.id, month: "2026-11", siteId: null, format: "pdf" };

test("the file route asks for the chosen month and site and keeps no copy", async () => {
  const calls = [];
  const answer = async (body, init) => {
    calls.push([body, init]);
    return { ok: true, status: 200, data: new Response("file").body };
  };
  const pdf = await answerReportFile(post(choice), answer);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(pdf.headers.get("cache-control"), "private, no-store");
  assert.equal(pdf.headers.get("content-disposition"), 'attachment; filename="gymtrack-rapport-2026-11.pdf"');
  assert.equal(await pdf.text(), "file");
  const csv = await answerReportFile(post({ ...choice, siteId: id(2), format: "csv" }), answer);
  assert.match(csv.headers.get("content-type"), /^text\/csv/);
  assert.deepEqual(calls, [
    [{ month: "2026-11", siteId: null, format: "pdf" }, { organizationId: organization.id }],
    [{ month: "2026-11", siteId: id(2), format: "csv" }, { organizationId: organization.id }],
  ]);
});

test("the file route refuses a bad choice before the API and hides the detail of a failure", async () => {
  const never = async () => assert.fail("the API must not be called");
  for (const body of [null, {}, { ...choice, month: "2026-13" }, { ...choice, format: "xls" }, { ...choice, siteId: "x" }, { ...choice, organizationId: "x" }]) {
    assert.equal((await answerReportFile(post(body), never)).status, 400);
  }
  const failed = await answerReportFile(post(choice), async () => ({ ok: false, error: { status: 0, message: "internal detail" } }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { code: "SERVICE_UNAVAILABLE" });
  assert.match(reportFileFailure(403), /Seul le propriétaire/);
  assert.match(reportFileFailure(503), /Réessayez/);
});
