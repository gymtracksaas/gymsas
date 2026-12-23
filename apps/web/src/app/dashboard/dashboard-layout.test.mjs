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

test("dashboardWidgetLayout renders upcoming then expired deadlines before cash", () => {
  const html = renderToStaticMarkup(dashboardWidgetLayout(
    createElement("p", null, "UPCOMING"),
    createElement("p", null, "EXPIRED"),
    createElement("p", null, "CASH"),
  ));
  assert.ok(html.indexOf("UPCOMING") < html.indexOf("EXPIRED"));
  assert.ok(html.indexOf("EXPIRED") < html.indexOf("CASH"));
  assert.match(html, /^<div class="grid gap-4 lg:grid-cols-2 lg:items-start"><p>UPCOMING<\/p><p>EXPIRED<\/p><\/div><p>CASH<\/p>$/);

  const cashOnly = renderToStaticMarkup(dashboardWidgetLayout(null, null, createElement("p", null, "CASH")));
  assert.equal(cashOnly, "<p>CASH</p>");

  const deadlinesOnly = renderToStaticMarkup(dashboardWidgetLayout(
    createElement("p", null, "UPCOMING"),
    createElement("p", null, "EXPIRED"),
    null,
  ));
  assert.doesNotMatch(deadlinesOnly, /CASH/);
});

test("dashboardWidgets keeps independent deadline and cash Suspense fallbacks in final order", () => {
  const pending = new Promise(() => {});
  const overview = {
    upcoming: pending,
    expired: pending,
    summary: pending,
    workspace: pending,
  };
  const html = renderToStaticMarkup(dashboardWidgets({
    organizationId: ORGANIZATION_ID,
    identityId: IDENTITY_ID,
    showCash: true,
    showDeadlines: true,
    ledgerHref: `/dashboard/payments?organization=${ORGANIZATION_ID}`,
    overview,
  }));
  const upcoming = html.indexOf('aria-label="Expiring soon"');
  const expired = html.indexOf('aria-label="Expired"');
  const cash = html.indexOf('aria-label="Cash overview"');
  assert.ok(upcoming >= 0 && expired > upcoming && cash > expired);
  assert.match(html, /Loading cash overview/);

  const deadlinesOnly = renderToStaticMarkup(dashboardWidgets({
    organizationId: ORGANIZATION_ID,
    identityId: IDENTITY_ID,
    showCash: false,
    showDeadlines: true,
    ledgerHref: null,
    overview,
  }));
  assert.ok(deadlinesOnly.indexOf('aria-label="Expiring soon"') < deadlinesOnly.indexOf('aria-label="Expired"'));
  assert.doesNotMatch(deadlinesOnly, /Cash overview/);

  const cashOnly = renderToStaticMarkup(dashboardWidgets({
    organizationId: ORGANIZATION_ID,
    identityId: IDENTITY_ID,
    showCash: true,
    showDeadlines: false,
    ledgerHref: null,
    overview,
  }));
  assert.match(cashOnly, /aria-label="Cash overview"/);
  assert.doesNotMatch(cashOnly, /Expiring soon|Expired/);
});

test("dashboard loading skeleton mirrors the final deadline-before-cash order and geometry", () => {
  const html = renderToStaticMarkup(createElement(DashboardLoading));
  const upcoming = html.indexOf("Expiring soon");
  const expired = html.indexOf("Expired");
  const cash = html.indexOf("Cash overview");
  assert.ok(upcoming >= 0 && expired > upcoming && cash > expired, "loading renders both deadline skeletons before cash");

  assert.match(html, /grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5/);
  assert.match(html, /<div class="h-\[60px\] rounded-2xl"><\/div>/);
  assert.match(html, /min-w-44 flex-1 flex-col gap-1\.5 sm:max-w-md/);
  assert.match(html, /grid gap-4 lg:grid-cols-2 lg:items-start/);
  assert.match(html, /grid gap-3 sm:grid-cols-3/);
  assert.ok(html.indexOf('<div class="h-11 w-14"></div>') < cash, "deadline header reserves the View all action row");
  assert.ok(html.includes("By site") && html.includes("By assistant"));
  assert.match(html, /lg:grid-cols-\[minmax\(0,7fr\)_minmax\(0,5fr\)\]/);
});

test("DirectLogin fallback builds deadline skeletons before the cash skeleton", () => {
  const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const fallback = page.slice(page.indexOf("fallback={dashboardWidgetLayout("), page.indexOf(")} />", page.indexOf("fallback={dashboardWidgetLayout(")));
  const upcoming = fallback.indexOf('WidgetSkeleton title="Expiring soon"');
  const expired = fallback.indexOf('WidgetSkeleton title="Expired"');
  const cash = fallback.indexOf("CashWidgetSkeleton");
  assert.ok(upcoming >= 0 && expired > upcoming && cash > expired, fallback);
  const widgets = page.indexOf("dashboardWidgets({ ...widgetOptions, overview: startedOverview })");
  assert.ok(widgets > 0, "normal workspace path reuses the started overview");
});

test("dashboard workspace keeps search and primary actions ahead of the suspended widgets", () => {
  const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const workspace = page.indexOf("const workspace = (");
  const scope = page.indexOf("<WorkspaceShell", workspace);
  const registerAction = page.indexOf("New member &amp; cash", scope);
  const frontDesk = page.indexOf('id="front-desk-heading"', scope);
  const search = page.indexOf("<QuickMemberSearch organizationId={organization.id} />", scope);
  const widgets = page.indexOf("dashboardWidgets({ ...widgetOptions, overview: startedOverview })", scope);
  assert.ok(workspace > 0 && scope > workspace && registerAction > scope && frontDesk > registerAction && search > frontDesk && widgets > search);
});

test("loading and widget skeletons keep the same card shells", () => {
  const deadline = renderToStaticMarkup(createElement(WidgetSkeleton, { title: "Expiring soon" }));
  const cash = renderToStaticMarkup(createElement(CashWidgetSkeleton));
  assert.match(deadline, /flex min-w-0 flex-wrap items-center justify-between gap-2/);
  assert.match(deadline, /rounded-xl border border-border bg-background px-3\.5 py-3/);
  assert.match(cash, /gap-1\.5 rounded-2xl p-4/);
  assert.match(cash, /gap-2 rounded-2xl p-5/);
});
