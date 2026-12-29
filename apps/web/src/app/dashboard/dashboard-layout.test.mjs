import { readFileSync } from "node:fs";
import module from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "../../../../../scripts/dev/ts-api.mjs";

const WEB_SRC = new URL("../../", import.meta.url);
const OVERVIEW_WIDGETS = new URL("./_components/overview/overview-widgets.tsx", import.meta.url).href;
const CASH_OVERVIEW = new URL("./_components/overview/cash-overview.tsx", import.meta.url).href;
const LOADING = new URL("./loading.tsx", import.meta.url).href;
const TRANSPILED = new Set([OVERVIEW_WIDGETS, CASH_OVERVIEW, LOADING]);

const REACT_URL = import.meta.resolve("react");
const stubs = new Map([
  ["next/link", "export default ({ children }) => children"],
  ["@/components/ui/card", `import { createElement } from ${JSON.stringify(REACT_URL)}; export const Card = ({ children, className }) => createElement("div", { className }, children)`],
  ["@/components/ui/skeleton", `import { createElement } from ${JSON.stringify(REACT_URL)}; export const Skeleton = ({ className }) => createElement("div", { className })`],
  ["./_components/loading-skeletons", "export const WorkspaceLoading = ({ children }) => children"],
  ["../../deadlines/reminder-buttons", "export const ReminderButtons = () => null"],
  ["../../deadlines/checkout-triggers", "export const RenewButton = () => null"],
  ["./subscription-reminder-banner", "export const SubscriptionReminderBanner = () => null"],
  ["./setup-checklist/setup-checklist-card", `import { createElement } from ${JSON.stringify(REACT_URL)}; export const SetupChecklistCard = () => createElement("div", { "data-setup-checklist-card": true }); export const SetupChecklistSkeleton = () => createElement("section", { "aria-label": "Bien démarrer votre salle" }, "Chargement de la liste de démarrage");`],
]);

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (TRANSPILED.has(context.parentURL) && stubs.has(specifier)) {
      return { url: `data:text/javascript,${encodeURIComponent(stubs.get(specifier))}`, shortCircuit: true };
    }
    if (specifier === "./_components/overview/overview-widgets" && context.parentURL === LOADING) {
      return { url: OVERVIEW_WIDGETS, shortCircuit: true };
    }
    if (specifier.endsWith("/cash-overview") && TRANSPILED.has(context.parentURL)) {
      return { url: CASH_OVERVIEW, shortCircuit: true };
    }
    if (specifier === "@/lib/format") return nextResolve(new URL("lib/format.ts", WEB_SRC).href, context);
    if (specifier.startsWith("@/")) return nextResolve(new URL(`${specifier.slice(2)}.ts`, WEB_SRC).href, context);
    if (context.parentURL?.startsWith(WEB_SRC.href) && /^\.{1,2}\/(?:\.{1,2}\/)*[A-Za-z0-9/_-]+$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (TRANSPILED.has(url)) {
      const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
      }).outputText;
      return { format: "module", source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { CashDetailsSkeleton, CashTotalsSkeleton } = await import("./_components/overview/cash-overview.tsx");
const { dashboardWidgetLayout, dashboardWidgets, WidgetSkeleton } = await import("./_components/overview/overview-widgets.tsx");
const { default: DashboardLoading } = await import("./loading.tsx");

const ORGANIZATION_ID = "00000000-0000-4000-8000-000000000001";
const IDENTITY_ID = "00000000-0000-4000-8000-000000000010";

test("dashboardWidgetLayout renders cash totals, then overdue, upcoming and expired lists, then cash details", () => {
  const slot = (text) => createElement("p", null, text);
  const slots = { cashTotals: slot("TOTALS"), overdue: slot("OVERDUE"), upcoming: slot("UPCOMING"), expired: slot("EXPIRED"), cashDetails: slot("DETAILS") };
  const none = { cashTotals: null, overdue: null, upcoming: null, expired: null, cashDetails: null };
  assert.match(renderToStaticMarkup(dashboardWidgetLayout(slots)),
    /^<p>TOTALS<\/p><div class="[^"]*lg:grid-cols-2 wide:grid-cols-3"><div class="[^"]*lg:col-span-2 wide:col-span-1"><p>OVERDUE<\/p><\/div><p>UPCOMING<\/p><p>EXPIRED<\/p><\/div><p>DETAILS<\/p>$/);
  assert.equal(renderToStaticMarkup(dashboardWidgetLayout({ ...none, cashTotals: slots.cashTotals, cashDetails: slots.cashDetails })), "<p>TOTALS</p><p>DETAILS</p>");
  assert.doesNotMatch(renderToStaticMarkup(dashboardWidgetLayout({ ...none, upcoming: slots.upcoming, expired: slots.expired })), /TOTALS|DETAILS|OVERDUE/);
});

test("dashboardWidgets keeps independent deadline and cash Suspense fallbacks in final order", () => {
  const pending = new Promise(() => {});
  const overview = {
    upcoming: pending,
    expired: pending,
    overdue: pending,
    summary: pending,
    workspace: pending,
  };
  const html = renderToStaticMarkup(dashboardWidgets({
    organizationId: ORGANIZATION_ID,
    identityId: IDENTITY_ID,
    showCash: true,
    showDeadlines: true,
    showOverdue: true,
    ledgerHref: `/dashboard/payments?organization=${ORGANIZATION_ID}`,
    overview,
  }));
  const overdue = html.indexOf('aria-label="Paiements en retard"');
  const upcoming = html.indexOf('aria-label="Abonnements bientôt expirés"');
  const expired = html.indexOf('aria-label="Abonnements expirés"');
  const cash = html.indexOf('aria-label="Résumé de la caisse"');
  const details = html.indexOf('aria-label="Détail de la caisse"');
  assert.ok(cash >= 0 && overdue > cash && upcoming > overdue && expired > upcoming && details > expired);
  assert.match(html, /Chargement du résumé de la caisse/);

  const deadlinesOnly = renderToStaticMarkup(dashboardWidgets({
    organizationId: ORGANIZATION_ID,
    identityId: IDENTITY_ID,
    showCash: false,
    showDeadlines: true,
    showOverdue: false,
    ledgerHref: null,
    overview,
  }));
  assert.ok(deadlinesOnly.indexOf('aria-label="Abonnements bientôt expirés"') < deadlinesOnly.indexOf('aria-label="Abonnements expirés"'));
  assert.doesNotMatch(deadlinesOnly, /Résumé de la caisse|Détail de la caisse|Paiements en retard/);

  const cashOnly = renderToStaticMarkup(dashboardWidgets({
    organizationId: ORGANIZATION_ID,
    identityId: IDENTITY_ID,
    showCash: true,
    showDeadlines: false,
    showOverdue: false,
    ledgerHref: null,
    overview,
  }));
  assert.match(cashOnly, /aria-label="Résumé de la caisse"/);
  assert.doesNotMatch(cashOnly, /Abonnements bientôt expirés|Abonnements expirés|Paiements en retard/);
});

test("dashboardWidgets keeps the setup checklist skeleton first when requested", () => {
  const pending = new Promise(() => {});
  const html = renderToStaticMarkup(dashboardWidgets({
    organizationId: ORGANIZATION_ID,
    identityId: IDENTITY_ID,
    showCash: true,
    showDeadlines: true,
    showOverdue: true,
    showSetupChecklist: true,
    ledgerHref: null,
    overview: { setupChecklist: pending, upcoming: pending, expired: pending, overdue: pending, summary: pending, workspace: pending },
  }));
  const checklist = html.indexOf("Chargement de la liste de démarrage");
  const cash = html.indexOf('aria-label="Résumé de la caisse"');
  assert.ok(checklist >= 0 && cash > checklist, html);
});

test("dashboard loading skeleton mirrors the final cash-totals-first order and geometry", () => {
  const html = renderToStaticMarkup(createElement(DashboardLoading));
  const overdue = html.indexOf("Paiements en retard");
  const upcoming = html.indexOf("Abonnements bientôt expirés");
  const expired = html.indexOf("Abonnements expirés");
  const cash = html.indexOf("Résumé de la caisse");
  const cashDetails = html.indexOf("Détail de la caisse");
  assert.ok(cash >= 0 && overdue > cash && upcoming > overdue && expired > upcoming && cashDetails > expired, "loading renders the cash totals, the deadline skeletons, then the cash details");

  assert.match(html, /grid grid-cols-2 gap-2 sm:grid-cols-3 lg:hidden/);
  assert.match(html, /<div class="h-11 rounded-2xl"><\/div>/);
  assert.match(html, /lg:grid-cols-2 wide:grid-cols-3/);
  assert.match(html, /grid grid-cols-2 gap-3 sm:grid-cols-3/);
  assert.ok(html.indexOf('<div class="h-11 w-14"></div>') < cashDetails, "deadline header reserves the view-all action row");
  assert.ok(html.includes("Par site") && html.includes("Par encaisseur"));
  assert.doesNotMatch(html, /lg:grid-cols-\[minmax\(0,7fr\)_minmax\(0,5fr\)\]/);
  const shortcuts = html.indexOf("grid grid-cols-2 gap-2 sm:grid-cols-3 lg:hidden");
  const access = html.lastIndexOf("h-5 w-28");
  assert.ok(shortcuts > cashDetails && access > shortcuts, "loading renders phone shortcuts after cash and the closed access row last");
});

test("DirectLogin fallback keeps cash totals above the lists and cash details below", () => {
  const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const fallback = page.slice(page.indexOf("fallback={dashboardWidgetLayout("), page.indexOf(")} />", page.indexOf("fallback={dashboardWidgetLayout(")));
  const overdue = fallback.indexOf('WidgetSkeleton title="Paiements en retard"');
  const upcoming = fallback.indexOf('WidgetSkeleton title="Abonnements bientôt expirés"');
  const expired = fallback.indexOf('WidgetSkeleton title="Abonnements expirés"');
  const totals = fallback.indexOf("CashTotalsSkeleton");
  const details = fallback.indexOf("CashDetailsSkeleton");
  assert.ok(totals >= 0 && overdue > totals && upcoming > overdue && expired > upcoming && details > expired, fallback);
  const widgets = page.indexOf("dashboardWidgets({ ...widgetOptions, overview: startedOverview })");
  assert.ok(widgets > 0, "normal workspace path reuses the started overview");
});

test("dashboard workspace keeps messages and primary actions ahead of the suspended widgets", () => {
  const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const workspace = page.indexOf("const workspace = (");
  const scope = page.indexOf("<WorkspaceShell", workspace);
  const registerAction = page.indexOf("Nouveau membre et encaissement", scope);
  const widgets = page.indexOf("dashboardWidgets({ ...widgetOptions, overview: startedOverview })", scope);
  assert.ok(workspace > 0 && scope > workspace && registerAction > scope && widgets > registerAction);
  const cashSetup = page.indexOf("{cashSetupNeeded(organization) ? <CashSetupPrompt /> : null}", scope);
  const gymStatus = page.indexOf('id="workspace-state-heading"', scope);
  const shortcuts = page.indexOf('aria-label="Accès rapide"', scope);
  const access = page.indexOf("<details ", scope);
  assert.ok(cashSetup > registerAction && gymStatus > cashSetup && widgets > gymStatus,
    "cash-code and gym-status messages stay between the header and the lists");
  assert.ok(shortcuts > widgets && access > shortcuts, "phone shortcuts follow the lists and cash, and the access section closes the page");
  assert.equal(page.indexOf('id="workspace-state-heading"', gymStatus + 1), -1, "the gym-status message renders once");
});

test("an Owner’s shortcuts are hidden from the permanent sidebar width and the access details are one closed native section", () => {
  const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.match(page, /isOwner \? "lg:hidden" : "lg:auto-cols-fr /);
  const details = page.slice(page.indexOf("<details "), page.indexOf("</details>"));
  assert.doesNotMatch(details.slice(0, details.indexOf(">") + 1), /\sopen[\s>]/, "the access section starts closed");
  assert.match(details, /<summary[^>]*>\s*Votre accès/);
  for (const id of ["sites-heading", "role-heading", "lifecycle-heading", "access-heading"]) {
    assert.ok(details.includes(`id="${id}"`), `${id} stays inside the access section`);
  }
  assert.ok(details.includes("site.timezone"), "sites keep their time zone inside the access section");
  assert.ok(details.includes('href="/select-organization"'), "the organization switch link stays inside the access section");
});

test("loading and widget skeletons keep the same card shells", () => {
  const deadline = renderToStaticMarkup(createElement(WidgetSkeleton, { title: "Abonnements bientôt expirés" }));
  const totals = renderToStaticMarkup(createElement(CashTotalsSkeleton));
  const details = renderToStaticMarkup(createElement(CashDetailsSkeleton));
  assert.match(deadline, /flex min-w-0 flex-wrap items-center justify-between gap-2/);
  assert.match(deadline, /min-h-32 min-w-0 flex-col gap-2 rounded-2xl bg-background px-3\.5 py-3\.5/);
  assert.match(totals, /gap-1 rounded-3xl p-4 sm:p-5/);
  assert.equal(totals.match(/<div class="min-h-[48] /g)?.length, 3, "every total reserves its reversal line");
  assert.match(details, /min-w-0 gap-2 rounded-3xl p-5/);
});
