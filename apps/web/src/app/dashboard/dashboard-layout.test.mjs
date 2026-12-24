import { readFileSync } from "node:fs";
import module from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const WEB_SRC = new URL("../../", import.meta.url);
const OVERVIEW_WIDGETS = new URL("./_components/overview/overview-widgets.tsx", import.meta.url).href;
const LOADING = new URL("./loading.tsx", import.meta.url).href;
const TRANSPILED = new Set([OVERVIEW_WIDGETS, LOADING]);

const REACT_URL = import.meta.resolve("react");
const stubs = new Map([
  ["next/link", "export default ({ children }) => children"],
  ["@/components/ui/card", `import { createElement } from ${JSON.stringify(REACT_URL)}; export const Card = ({ children, className }) => createElement("div", { className }, children)`],
  ["@/components/ui/skeleton", `import { createElement } from ${JSON.stringify(REACT_URL)}; export const Skeleton = ({ className }) => createElement("div", { className })`],
  ["./_components/loading-skeletons", "export const WorkspaceLoading = ({ children }) => children"],
  ["../../deadlines/reminder-buttons", "export const ReminderButtons = () => null"],
  ["../../deadlines/checkout-triggers", "export const RenewButton = () => null"],
]);

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (TRANSPILED.has(context.parentURL) && stubs.has(specifier)) {
      return { url: `data:text/javascript,${encodeURIComponent(stubs.get(specifier))}`, shortCircuit: true };
    }
    if (specifier === "./_components/overview/overview-widgets" && context.parentURL === LOADING) {
      return { url: OVERVIEW_WIDGETS, shortCircuit: true };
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

const { CashWidgetSkeleton, dashboardWidgetLayout, dashboardWidgets, WidgetSkeleton } = await import("./_components/overview/overview-widgets.tsx");
const { default: DashboardLoading } = await import("./loading.tsx");

const ORGANIZATION_ID = "00000000-0000-4000-8000-000000000001";
const IDENTITY_ID = "00000000-0000-4000-8000-000000000010";

test("dashboardWidgetLayout renders overdue payments, then upcoming and expired deadlines, before cash", () => {
  const html = renderToStaticMarkup(dashboardWidgetLayout(
    createElement("p", null, "UPCOMING"),
    createElement("p", null, "EXPIRED"),
    createElement("p", null, "CASH"),
    createElement("p", null, "OVERDUE"),
  ));
  assert.ok(html.indexOf("UPCOMING") < html.indexOf("EXPIRED"));
  assert.ok(html.indexOf("EXPIRED") < html.indexOf("CASH"));
  assert.match(html, /^<p>OVERDUE<\/p><div class="grid gap-4 lg:grid-cols-2 lg:items-start"><p>UPCOMING<\/p><p>EXPIRED<\/p><\/div><p>CASH<\/p>$/);

  const cashOnly = renderToStaticMarkup(dashboardWidgetLayout(null, null, createElement("p", null, "CASH"), null));
  assert.equal(cashOnly, "<p>CASH</p>");

  const deadlinesOnly = renderToStaticMarkup(dashboardWidgetLayout(
    createElement("p", null, "UPCOMING"),
    createElement("p", null, "EXPIRED"),
    null,
    null,
  ));
  assert.doesNotMatch(deadlinesOnly, /CASH|OVERDUE/);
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
  assert.ok(overdue >= 0 && upcoming > overdue && expired > upcoming && cash > expired);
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
  assert.doesNotMatch(deadlinesOnly, /Résumé de la caisse|Paiements en retard/);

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

test("dashboard loading skeleton mirrors the final deadline-before-cash order and geometry", () => {
  const html = renderToStaticMarkup(createElement(DashboardLoading));
  const overdue = html.indexOf("Paiements en retard");
  const upcoming = html.indexOf("Abonnements bientôt expirés");
  const expired = html.indexOf("Abonnements expirés");
  const cash = html.indexOf("Résumé de la caisse");
  assert.ok(overdue >= 0 && upcoming > overdue && expired > upcoming && cash > expired, "loading renders every deadline skeleton before cash");

  assert.match(html, /grid grid-cols-2 gap-2 sm:grid-cols-3 lg:hidden/);
  assert.match(html, /<div class="h-11 rounded-2xl"><\/div>/);
  assert.match(html, /min-w-0 flex-1 flex-col gap-1\.5 sm:min-w-44 sm:max-w-md/);
  assert.match(html, /flex min-w-0 flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-end/);
  assert.match(html, /grid gap-4 lg:grid-cols-2 lg:items-start/);
  assert.match(html, /grid gap-3 sm:grid-cols-3/);
  assert.ok(html.indexOf('<div class="h-11 w-14"></div>') < cash, "deadline header reserves the view-all action row");
  assert.ok(html.includes("Par site") && html.includes("Par encaisseur"));
  assert.doesNotMatch(html, /lg:grid-cols-\[minmax\(0,7fr\)_minmax\(0,5fr\)\]/);
  const search = html.indexOf("h-11 w-24 rounded-lg");
  const shortcuts = html.indexOf("grid grid-cols-2 gap-2 sm:grid-cols-3 lg:hidden");
  const access = html.lastIndexOf("h-5 w-28");
  assert.ok(search >= 0 && search < overdue, "loading renders the search before the deadline skeletons");
  assert.ok(shortcuts > cash && access > shortcuts, "loading renders phone shortcuts after cash and the closed access row last");
});

test("DirectLogin fallback builds deadline skeletons before the cash skeleton", () => {
  const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const fallback = page.slice(page.indexOf("fallback={dashboardWidgetLayout("), page.indexOf(")} />", page.indexOf("fallback={dashboardWidgetLayout(")));
  const overdue = fallback.indexOf('WidgetSkeleton title="Paiements en retard"');
  const upcoming = fallback.indexOf('WidgetSkeleton title="Abonnements bientôt expirés"');
  const expired = fallback.indexOf('WidgetSkeleton title="Abonnements expirés"');
  const cash = fallback.indexOf("CashWidgetSkeleton");
  assert.ok(upcoming >= 0 && expired > upcoming && cash > expired && overdue > cash, fallback);
  const widgets = page.indexOf("dashboardWidgets({ ...widgetOptions, overview: startedOverview })");
  assert.ok(widgets > 0, "normal workspace path reuses the started overview");
});

test("dashboard workspace keeps search and primary actions ahead of the suspended widgets", () => {
  const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const workspace = page.indexOf("const workspace = (");
  const scope = page.indexOf("<WorkspaceShell", workspace);
  const registerAction = page.indexOf("Nouveau membre et encaissement", scope);
  const frontDesk = page.indexOf('id="front-desk-heading"', scope);
  const search = page.indexOf("<QuickMemberSearch organizationId={organization.id} />", scope);
  const widgets = page.indexOf("dashboardWidgets({ ...widgetOptions, overview: startedOverview })", scope);
  assert.ok(workspace > 0 && scope > workspace && registerAction > scope && frontDesk > registerAction && search > frontDesk && widgets > search);
  const cashSetup = page.indexOf("{cashSetupNeeded(organization) ? <CashSetupPrompt /> : null}", scope);
  const gymStatus = page.indexOf('id="workspace-state-heading"', scope);
  const shortcuts = page.indexOf('aria-label="Accès rapide"', scope);
  const access = page.indexOf("<details ", scope);
  assert.ok(cashSetup > registerAction && gymStatus > cashSetup && frontDesk > gymStatus,
    "cash-code and gym-status messages stay between the header and the search");
  assert.ok(shortcuts > widgets && access > shortcuts, "phone shortcuts follow the lists and cash, and the access section closes the page");
  assert.equal(page.indexOf('id="workspace-state-heading"', gymStatus + 1), -1, "the gym-status message renders once");
  assert.equal(page.indexOf("<QuickMemberSearch", search + 1), -1, "the member search renders once");
});

test("dashboard shortcuts are hidden from the permanent sidebar width and the access details are one closed native section", () => {
  const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.match(page, /aria-label="Accès rapide"\s+className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:hidden"/);
  const details = page.slice(page.indexOf("<details "), page.indexOf("</details>"));
  assert.doesNotMatch(details.slice(0, details.indexOf(">") + 1), /\sopen[\s>]/, "the access section starts closed");
  assert.match(details, /<summary[^>]*>\s*Votre accès/);
  for (const id of ["sites-heading", "role-heading", "lifecycle-heading", "access-heading"]) {
    assert.ok(details.includes(`id="${id}"`), `${id} stays inside the access section`);
  }
  assert.ok(details.includes("site.timezone"), "sites keep their time zone inside the access section");
  assert.ok(details.includes('href="/select-organization"'), "the organization switch link stays inside the access section");
});

test("member search stacks its button below the field on phones", () => {
  const search = readFileSync(new URL("./_components/quick-member-search.tsx", import.meta.url), "utf8");
  assert.match(search, /flex min-w-0 flex-col items-stretch gap-3 sm:flex-row/);
  assert.match(search, /placeholder="Nom, téléphone ou matricule"/);
});

test("loading and widget skeletons keep the same card shells", () => {
  const deadline = renderToStaticMarkup(createElement(WidgetSkeleton, { title: "Abonnements bientôt expirés" }));
  const cash = renderToStaticMarkup(createElement(CashWidgetSkeleton));
  assert.match(deadline, /flex min-w-0 flex-wrap items-center justify-between gap-2/);
  assert.match(deadline, /rounded-xl border border-border bg-background px-3\.5 py-3/);
  assert.match(cash, /gap-1\.5 rounded-2xl p-4/);
  assert.match(cash, /gap-2 rounded-2xl p-5/);
});
