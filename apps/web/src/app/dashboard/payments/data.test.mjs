import { channel as diagnosticsChannel } from "node:diagnostics_channel";
import { readFileSync } from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { renderToReadableStream } from "react-dom/server";
import ts from "../../../../../../scripts/dev/ts-api.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CUSTOMER_API_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/customer-api.ts")).href;
const API_LIBRARY_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/")).href;

const WEB_SRC = new URL("../../../", import.meta.url);
const pageModules = new Set([
  new URL("./page.tsx", import.meta.url).href,
  new URL("../deadlines/page.tsx", import.meta.url).href,
  new URL("../members/page.tsx", import.meta.url).href,
  new URL("../members/_components/member-state.tsx", import.meta.url).href,
  new URL("../staff/page.tsx", import.meta.url).href,
  new URL("../staff/_components/staff-state.tsx", import.meta.url).href,
  new URL("../_components/workspace-failure.tsx", import.meta.url).href,
  new URL("../_components/workspace-refusal.tsx", import.meta.url).href,
]);
const presentationModules = new Map([
  ["next/link", "export default ({ children }) => children"],
  ["@/components/pagination", "export const Pagination = () => null"],
  ["@/components/ui/skeleton", "export const Skeleton = () => null"],
  ["@/components/status", "export const StatusPill = ({ label }) => label"],
  ["@/components/ui/badge", "export const Badge = ({ children }) => children"],
  ["@/components/ui/select", "export const NativeSelect = ({ children }) => children"],
  ["@/components/ui/table", "export const Table = ({ children }) => children"],
  ["@/components/actions", "export const ActionLink = ({ children }) => children; export const PRIMARY_ACTION_CLASS = ''; export const SECONDARY_ACTION_CLASS = ''"],
  ["@/components/app-screen", "export const AppScreen = ({ title, lead }) => [title, lead].join(' ')"],
  ["@/components/empty-state", "export const EmptyState = ({ title }) => title"],
  ["@/components/page-header", "export const PageHeader = ({ title, description }) => [title, description].join(' ')"],
  ["@/components/ui/input", "export const Input = () => null"],
  ["@/components/ui/label", "export const Label = ({ children }) => children"],
  ["@/components/ui/button", "export const Button = ({ children }) => children"],
  ["@/components/ui/card", "export const Card = ({ children }) => children"],
  ["@/components/unsaved-changes", "export const WorkspaceLink = ({ children }) => children"],
  ["../_components/member-answer/answer-dialog", "export const AnswerSummary = () => null; export const MemberAnswerDialog = () => null"],
  ["../deadlines/checkout-workspace", "export const CheckoutWorkspace = ({ children }) => children"],
  ["../deadlines/checkout-triggers", "export const CodeButton = () => null; export const PeriodCollectButton = () => null; export const RenewButton = () => null; export const SettlementButton = () => null"],
  ["./checkout-workspace", "export const CheckoutWorkspace = ({ children }) => children"],
  ["./checkout-triggers", "export const CodeButton = () => null; export const RowActions = () => null"],
  ["./action-cells", "export const ActionCells = ({ reminder, actions }) => [reminder, actions]"],
  ["./deadline-export", "export const DeadlineExport = () => null"],
  ["./reminder-buttons", "export const ReminderButtons = () => null"],
  ["./reminder-selection", "export const ReminderSelection = ({ children }) => children; export const SelectDeadline = () => null"],
  ["./_components/add-member-dialog", "export const AddMemberDialog = () => null"],
  ["./_components/member-form", "export const MemberForm = () => null"],
  ["./_components/insurance-reminder", "export const InsuranceReminder = () => null"],
  ["./_components/member-membership-summary", "export const MemberPaymentActions = () => null"],
  ["./_components/members-workspace", "export const MembersWorkspace = ({ children }) => children"],
  ["./_components/coverage-selection", "export const CoverageSelectionBar = () => null; export const CoverageSelectionButton = () => null; export const CoverageSelectionProvider = ({ children }) => children; export const CoverageSelectMember = () => null"],
  ["./actions", "export const createStaffAction = () => null; export const createMemberAction = () => null"],
  ["../_components/loading-skeletons", "export const ListRowsSkeleton = ({ label }) => label; export const Skeleton = () => null"],
  ["../_components/live-filter-form", "export const LiveFilterForm = ({ children }) => children"],
  ["@/app/dashboard/_components/live-filter-form", "export const LiveFilterForm = ({ children }) => children"],
  ["../_components/record-ui", "export const InitialsMark = () => null; export const RecordLink = ({ children }) => children; export const filterBarClass = ''; export const recordInnerLinkClass = ''; export const recordListClass = ''; export const recordRowClass = ''"],
  ["../_components/workspace-shell", "export const WorkspaceShell = ({ children }) => children"],
  ["./workspace-shell", "export const WorkspaceShell = ({ children }) => children"],
  ["./dashboard-shell", "export const WorkspaceScopeClear = () => null"],
  ["./dashboard-form-dialog", "export const FormDialogBody = ({ children }) => children"],
  ["../_components/dashboard-shell", "export const WorkspaceScopeClear = () => null"],
  ["./fee-totals", "export const FeeTotals = () => null"],
  ["./ledger-shortcuts", "export const LedgerShortcuts = () => null"],
  ["./ledger-retry", "export const RetryLedger = () => 'Réessayer'"],
  ["./collector-combobox", "export const LedgerCollectorCombobox = ({ selectedLabel }) => selectedLabel"],
  ["./correction-button", "export const CorrectionButton = ({ cancelled }) => cancelled ? 'Voir la correction' : 'Corriger'"],
  ["./_components/add-staff-dialog", "export const AddStaffButton = () => null; export const AddStaffProvider = ({ children }) => children"],
  ["../payments/pin-controls", "export const CashPinToggle = () => null"],
  ["next/headers", "export const cookies = async () => ({ get: () => undefined })"],
]);

const API_AUTH_STUB = `
export async function getRequestAuth() {
  globalThis.__ledgerProbe.authCalls++;
  return globalThis.__ledgerProbe.auth;
}
`;

globalThis.__ledgerProbe = {
  authCalls: 0,
  auth: { user: { id: "00000000-0000-4000-8000-000000000010", email: "staff@example.test" }, accessToken: "verified-token" },
};

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (pageModules.has(context.parentURL) && presentationModules.has(specifier)) {
      const source = presentationModules.get(specifier);
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    }
    if (specifier === "next/navigation") return nextResolve("next/dist/client/components/redirect.js", context);
    if (specifier === "./_components/staff-state") return nextResolve("./_components/staff-state.tsx", context);
    if (specifier === "./_components/member-state") return nextResolve("./_components/member-state.tsx", context);
    if (specifier === "../../_components/workspace-failure") return nextResolve("../../_components/workspace-failure.tsx", context);
    if (specifier === "../_components/workspace-refusal") return nextResolve("../_components/workspace-refusal.tsx", context);
    if (specifier === "@/lib/api/server-api") return nextResolve(new URL("server-api.ts", API_LIBRARY_PATH).href, context);
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API_PATH, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY_PATH)) {
      return { url: "test-stub:api-auth", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) return nextResolve(new URL(`${specifier.slice(2)}.ts`, WEB_SRC).href, context);
    if (context.parentURL?.startsWith(WEB_SRC.href) && /^\.{1,2}\/[A-Za-z0-9/_-]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:api-auth") {
      return { format: "module", source: API_AUTH_STUB, shortCircuit: true };
    }
    if (pageModules.has(url)) {
      const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
      }).outputText;
      return { format: "module", source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { canReadCashSummary } = await import("../deadlines/contracts.ts");
const { POST: postCollectorSearch } = await import("./collector-search/route.ts");
const { listPayments, loadDashboardOverview, resolveLedgerCollector, searchLedgerCollectors } = await import("./data.ts");

const { default: PaymentsPage } = await import("./page.tsx");
const { default: DeadlinesPage } = await import("../deadlines/page.tsx");
const { default: MembersPage } = await import("../members/page.tsx");
const { default: StaffPage } = await import("../staff/page.tsx");

const API_URL = "https://api.example.test";
process.env.NEXT_PUBLIC_API_URL = API_URL;

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);

const organization = (overrides = {}) => ({
  id: ORGANIZATION_ID,
  name: "Gym",
  role: "owner",
  status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false,
  hasCashPin: true,
  ...overrides,
});

const custom = (permissions) => organization({
  role: "custom",
  customRole: { id: id(9), name: "Front desk", permissions },
});

const bucket = { count: 1, netAmountMinor: "30000", reversedCount: 0, reversedAmountMinor: "0" };
const overviewResponse = (...sections) => new Response(
  sections.map(section => JSON.stringify(section) + "\n").join(""),
  { headers: { "content-type": "application/x-ndjson" } },
);

const ledgerPath = "/payments/ledger-stream";
const ledgerResponse = (payload, selected = currentOrganization) => overviewResponse(
  { workspace: { user: { id: id(10), email: "staff@example.test" }, organization: selected, organizationCount: 1 + extraOrganizations.length, platformAdmin: false } },
  { ledger: payload },
);

const summaryPayload = () => ({
  currency: "MAD",
  today: bucket, week: bucket, month: bucket,
  sites: [], assistants: [],
});

const staffMember = (n, overrides = {}) => ({
  id: id(n),
  organizationId: ORGANIZATION_ID,
  authUserId: id(n + 100),
  displayName: `Assistant ${n}`,
  contactEmail: `assistant-${n}@example.test`,
  customRoleId: null,
  customRoleName: null,
  assignmentRevision: 1,
  role: null,
  status: "active",
  revokedAt: null,
  siteIds: [id(2)],
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const staffPage = (items, offset = 0, hasMore = false) =>
  Response.json({ items, limit: 100, offset, hasMore });

let currentOrganization = organization();
let extraOrganizations = [];
const calls = [];
let respond = () => {
  throw new Error("no API answer configured");
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const request = { method: (init.method ?? "GET").toUpperCase(), url: String(url), headers: init.headers };
  calls.push(request);
  const response = await respond({ ...request, signal: init.signal });
  return projectWorkspace(request, response);
};

async function projectWorkspace(request, response) {
  if (request.headers?.["x-gymtrack-workspace"] !== "selected" || !response.ok) return response;
  const selected = [currentOrganization, ...extraOrganizations]
    .find((candidate) => candidate.id.toLowerCase() === request.headers["x-organization-id"]);
  if (!selected) return Response.json({ code: "FORBIDDEN" }, { status: 403 });
  return Response.json({
    data: await response.json(),
    workspace: { user: { id: id(10), email: "staff@example.test" }, organization: selected, organizationCount: 1 + extraOrganizations.length, platformAdmin: false },
  }, { status: response.status, headers: { "x-gymtrack-workspace": "selected" } });
}

beforeEach(() => {
  calls.length = 0;
  globalThis.__ledgerProbe.authCalls = 0;
  currentOrganization = organization();
  extraOrganizations = [];
  respond = ({ url, headers }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "staff@example.test" },
        organizations: [currentOrganization],
        platformAdmin: false,
      });
    }
    if (url.endsWith("/dashboard-overview")) return overviewResponse(
      { upcoming: { items: [], hasMore: false } },
      { expired: { items: [], hasMore: false } },
      { summary: summaryPayload() },
    );
    if (url.includes(`${ledgerPath}?`)) {
      const selected = [currentOrganization, ...extraOrganizations].find(item => item.id.toLowerCase() === headers?.["x-organization-id"]);
      if (!selected || selected.role !== "owner") return Response.json({ code: "FORBIDDEN" }, { status: 403 });
      const filtered = new URL(url).searchParams.has("recordedByAuthUserId");
      return ledgerResponse({ items: [], limit: 25, offset: 0, hasMore: false, ...(filtered ? { selectedCollector: null } : {}) }, selected);
    }
    if (url.includes("/payments?")) return Response.json({ items: [], limit: 25, offset: 0, hasMore: false });
    if (url.includes("/membership-deadlines?")) return Response.json({ items: [], hasMore: false });
    if (url.includes("/members?")) return Response.json({ items: [], limit: 25, offset: 0, hasMore: false });
    if (url.includes("/staff?")) return staffPage([], 0, false);
    throw new Error("unexpected dispatch to " + url);
  };
});

const dispatched = (fragment) => calls.filter((call) => call.url.includes(fragment) && !call.url.includes("/v1/me/context"));

const renderPage = async (Page, params) => {
  let renderError;
  const stream = await renderToReadableStream(await Page({ searchParams: Promise.resolve(params) }), {
    onError(error) { renderError = error; },
  });
  const html = await new Response(stream).text();
  if (renderError) throw renderError;
  return html;
};
const requestedPaths = () => calls.map(({ url }) => new URL(url).pathname);
const selectionParams = () => ({ organization: ORGANIZATION_ID, recordedByAuthUserId: id(121) });
const contextResponse = (organizations) => Response.json({
  user: { id: id(10), email: "staff@example.test" },
  organizations,
  platformAdmin: false,
});

for (const [Page, route, listPath, denied, empty] of [
  [MembersPage, "/dashboard/members", "/members", "Votre rôle ne donne pas accès à la page Membres.", "Aucun membre pour le moment"],
  [DeadlinesPage, "/dashboard/deadlines", "/membership-deadlines", "Accès refusé", "Aucun abonnement à renouveler"],
]) {
  test(`${route} renders from one projected list read with no context call`, async () => {
    const html = await renderPage(Page, { organization: ORGANIZATION_ID });
    assert.deepEqual(requestedPaths(), [listPath]);
    assert.match(html, new RegExp(empty));
  });

  test(`${route} denies a custom role without read grants and preserves organization redirects`, async () => {
    currentOrganization = custom([]);
    const html = await renderPage(Page, { organization: ORGANIZATION_ID });
    assert.match(html, new RegExp(denied));
    assert.doesNotMatch(html, new RegExp(empty));

    const fallback = respond;
    for (const [context, destination] of [
      [contextResponse([organization()]), `${route}?organization=${ORGANIZATION_ID}`],
      [contextResponse([organization(), organization({ id: id(99) })]), "/select-organization"],
      [Response.json({}, { status: 401 }), "/login"],
      [Response.json({}, { status: 403 }), "/no-access"],
    ]) {
      calls.length = 0;
      respond = (request) => request.url.endsWith("/v1/me/context") ? context : fallback(request);
      await assert.rejects(renderPage(Page, {}), { digest: `NEXT_REDIRECT;replace;${destination};307;` });
      assert.deepEqual(requestedPaths(), ["/v1/me/context"]);
    }
  });
}

test("Caisse renders the authorized filters before the ledger frame without a second request", async () => {
  let controller;
  const encoder = new TextEncoder();
  const fallback = respond;
  const workspace = { user: { id: id(10), email: "staff@example.test" }, organization: currentOrganization, organizationCount: 1, platformAdmin: false };
  respond = (request) => !request.url.includes(`${ledgerPath}?`) ? fallback(request) : new Response(new ReadableStream({
    start(value) {
      controller = value;
      value.enqueue(encoder.encode(JSON.stringify({ workspace }) + "\n"));
    },
  }), { headers: { "content-type": "application/x-ndjson" } });
  const stream = await renderToReadableStream(await PaymentsPage({ searchParams: Promise.resolve({ organization: ORGANIZATION_ID }) }));
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let rendered = "";
  try {
    for (let index = 0; index < 10 && !rendered.includes('Chargement des encaissements'); index++) {
      const part = await reader.read();
      if (part.done) break;
      rendered += decoder.decode(part.value, { stream: true });
    }
    assert.match(rendered, /Caisse/);
    assert.match(rendered, /Encaissé du/);
    assert.match(rendered, /Chargement des encaissements/);
    assert.deepEqual(requestedPaths(), [ledgerPath]);
  } finally {
    controller.enqueue(encoder.encode(JSON.stringify({ ledger: {items:[],limit:25,offset:0,hasMore:false} }) + "\n"));
    controller.close();
    while (!(await reader.read()).done) {}
    reader.releaseLock();
  }
});

test("filtered Payments labels the selected collector from its single ledger read without a Staff list call", async () => {
  const fallback = respond;
  for (const [selectedCollector, label] of [
    [{ authUserId: id(121), displayName: "Assistant 21", role: null }, /Assistant 21/],
    [null, /Auteur inconnu/],
    [{ authUserId: id(122), displayName: "Assistant 22", role: null }, /Auteur inconnu/],
  ]) {
    calls.length = 0;
    respond = (request) => request.url.includes(`${ledgerPath}?`)
      ? ledgerResponse({ items: [], limit: 25, offset: 0, hasMore: false, selectedCollector })
      : fallback(request);
    const html = await renderPage(PaymentsPage, selectionParams());
    assert.match(html, label);
    assert.doesNotMatch(html, /Assistant 22/);
    assert.deepEqual(requestedPaths(), [ledgerPath], "an explicit selection or unavailability never falls back to Staff");
  }
});

test("a streamed ledger missing its selected collector preserves the filter and shows unavailable rows", async () => {
  const fallback = respond;
  respond = (request) => request.url.includes(`${ledgerPath}?`)
    ? ledgerResponse({ items: [], limit: 25, offset: 0, hasMore: false })
    : fallback(request);
  const html = await renderPage(PaymentsPage, selectionParams());
  assert.match(html, /Filtre encaisseur conservé/);
  assert.match(html, /Caisse indisponible/);
  assert.match(html, new RegExp(`name="recordedByAuthUserId" value="${id(121)}"`));
  assert.deepEqual(requestedPaths(), [ledgerPath]);
});

test("a list-only Staff visit makes one directory read and no role option read", async () => {
  const fallback = respond;
  respond = (request) => {
    if (request.url.includes("/staff?")) {
      assert.equal(new URL(request.url).searchParams.get("offset"), "25");
      return Response.json({ items: [], limit: 25, offset: 25, hasMore: false });
    }
    return fallback(request);
  };

  const html = await renderPage(StaffPage, { organization: ORGANIZATION_ID, offset: "25" });
  assert.match(html, /Aucune personne dans l’équipe/);
  assert.deepEqual(requestedPaths(), ["/staff"]);
  assert.equal(new URL(calls[0].url).searchParams.get("excludeOwner"), "true");
  assert.equal(dispatched("/staff-roles").length, 0, "role options wait for the dialog");
});

test("Payments ledger failures never render the selected collector", async () => {
  const fallback = respond;
  for (const [status, expected] of [[401, "/login"], [403, "Accès refusé"], [503, "Caisse indisponible"]]) {
    calls.length = 0;
    respond = (request) => request.url.includes(`${ledgerPath}?`)
      ? Response.json({ message: "ledger failed" }, { status })
      : request.url.includes("/staff?")
        ? Response.json({ items: [staffMember(21)], limit: 1, offset: 0, hasMore: false })
        : fallback(request);
    const render = renderPage(PaymentsPage, selectionParams());
    if (status === 401) {
      await assert.rejects(render, { digest: "NEXT_REDIRECT;replace;/login;307;" });
    } else {
      const html = await render;
      assert.match(html, new RegExp(expected));
      assert.doesNotMatch(html, /Assistant 21/);
      if (status === 503) assert.match(html, /Vos filtres sont conservés/);
    }
  }
});

test("both pages redirect revoked or denied unscoped sessions to no access", async () => {
  for (const Page of [PaymentsPage, StaffPage]) {
    for (const [response, destination] of [
      [() => contextResponse([]), "/no-access"],
      [() => Response.json({ code: "CREDENTIAL_REVOKED" }, { status: 403 }), "/no-access"],
      [() => Response.json({}, { status: 401 }), "/login"],
    ]) {
      calls.length = 0;
      respond = response;
      await assert.rejects(renderPage(Page, {}), { digest: `NEXT_REDIRECT;replace;${destination};307;` });
      assert.deepEqual(requestedPaths(), ["/v1/me/context"]);
    }
  }
});

test("Caisse offers Réinitialiser only for a filter in the address, including an invalid date", async () => {
  const page = (params) => renderPage(PaymentsPage, { organization: ORGANIZATION_ID, ...params });
  assert.doesNotMatch(await page({}), /Réinitialiser/);
  assert.doesNotMatch(await page({ siteId: "", receivedFrom: "" }), /Réinitialiser/);
  for (const params of [{ reversal: "active" }, { siteId: id(2) }, { receivedFrom: "2026-11-01" }, { receivedFrom: "2026-02-31" }]) {
    assert.equal((await page(params)).match(/Réinitialiser/g)?.length, 1, JSON.stringify(params));
  }
});

test("a reversed or invalid date range shows an inline error and sends no ledger request", async () => {
  for (const [params, field] of [
    [{ receivedFrom: "2026-11-30", receivedTo: "2026-11-01" }, "ledger-received-to"],
    [{ receivedFrom: "2026-02-31" }, "ledger-received-from"],
  ]) {
    calls.length = 0;
    const html = await renderPage(PaymentsPage, { organization: ORGANIZATION_ID, siteId: id(2), offset: "50", ...params });
    assert.match(html, /role="alert"/);
    assert.match(html, /id="ledger-date-issue"/);
    assert.match(html, new RegExp(`id="${field}"[^>]*aria-invalid="true"[^>]*aria-describedby="ledger-date-issue"`));
    for (const value of Object.values(params)) assert.match(html, new RegExp(`value="${value}"`), "the user's input is kept");
    assert.doesNotMatch(html, /Caisse indisponible/);
    assert.deepEqual(dispatched(ledgerPath), [], "no ledger request for an invalid range");
    assert.deepEqual(requestedPaths(), ["/v1/me/context"]);
  }
});

test("an invalid date range keeps the selected collector without reading the ledger", async () => {
  const fallback = respond;
  respond = (request) => request.url.includes("/staff?")
    ? Response.json({ items: [staffMember(21)], limit: 1, offset: 0, hasMore: false })
    : fallback(request);
  const html = await renderPage(PaymentsPage, { ...selectionParams(), receivedFrom: "2026-11-30", receivedTo: "2026-11-01" });
  assert.match(html, /Assistant 21/);
  assert.match(html, /ledger-date-issue/);
  assert.deepEqual(dispatched("/payments"), []);
  assert.deepEqual(requestedPaths(), ["/v1/me/context", "/staff"]);
});

test("an invalid date range still respects organization access and other malformed filters", async () => {
  assert.match(await renderPage(PaymentsPage, { organization: id(99), receivedFrom: "2026-11-30", receivedTo: "2026-11-01" }), /Accès refusé/);
  assert.deepEqual(dispatched("/payments"), []);
  calls.length = 0;
  assert.match(await renderPage(PaymentsPage, { organization: ORGANIZATION_ID, siteId: "bad", receivedFrom: "2026-11-30", receivedTo: "2026-11-01" }), /Caisse indisponible/);
  assert.deepEqual(requestedPaths(), []);
});

test("a malformed bound combined with a repeated bound remains an invalid query", async () => {
  const repeated = ["2026-03-01", "2026-03-02"];
  for (const bounds of [
    { receivedFrom: "2026-02-31", receivedTo: repeated },
    { receivedFrom: repeated, receivedTo: "2026-02-31" },
  ]) {
    calls.length = 0;
    const html = await renderPage(PaymentsPage, { organization: ORGANIZATION_ID, ...bounds });
    assert.match(html, /Caisse indisponible/);
    assert.doesNotMatch(html, /ledger-date-issue/);
    assert.deepEqual(requestedPaths(), []);
  }
});

test("valid single, equal and future bounds still read the ledger", async () => {
  for (const params of [{ receivedFrom: "2026-11-01" }, { receivedTo: "2026-11-30" }, { receivedFrom: "2026-11-15", receivedTo: "2026-11-15" }, { receivedFrom: "2099-01-01" }]) {
    calls.length = 0;
    const html = await renderPage(PaymentsPage, { organization: ORGANIZATION_ID, ...params });
    assert.doesNotMatch(html, /ledger-date-issue/);
    const [ledger] = dispatched(`${ledgerPath}?`);
    assert.ok(ledger, JSON.stringify(params));
    const query = new URL(ledger.url).searchParams;
    for (const [key, value] of Object.entries(params)) assert.equal(query.get(key), value);
  }
});

test("invalid filters and foreign organizations retain the existing page errors", async () => {
  assert.match(await renderPage(PaymentsPage, { organization: ORGANIZATION_ID, offset: "invalid" }), /Caisse indisponible/);
  assert.deepEqual(requestedPaths(), [], "an invalid query dispatches nothing");
  assert.match(await renderPage(PaymentsPage, { organization: id(99) }), /Accès refusé/);
  assert.deepEqual(requestedPaths(), [ledgerPath, "/v1/me/context"]);

  calls.length = 0;
  assert.match(await renderPage(StaffPage, { organization: ["invalid"] }), /Vérifiez les informations de la personne/);
  assert.match(await renderPage(StaffPage, { organization: "invalid" }), /Vérifiez les informations de la personne/);
  assert.deepEqual(requestedPaths(), []);

  assert.match(await renderPage(StaffPage, { organization: id(99) }), /Seul un propriétaire/);
  assert.equal(dispatched("/staff-roles").length, 0);
});

test("suspended staff organizations stay read-only without a role lookup", async () => {
  currentOrganization = organization({ status: "suspended" });
  const fallback = respond;
  respond = (request) => request.url.includes("/staff?")
    ? Response.json({ items: [], limit: 25, offset: 0, hasMore: false })
    : fallback(request);

  const html = await renderPage(StaffPage, { organization: ORGANIZATION_ID });
  assert.match(html, /Cette salle est en lecture seule/);
  assert.match(html, /Aucune personne dans l’équipe/);
  assert.doesNotMatch(html, /Code de caisse/);
  assert.deepEqual(requestedPaths(), ["/staff"]);
});

test("an owner fetches all three sections with one overview request", async () => {
  const result = loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: true, showOverdue: false });
  assert.equal((await result.summary).today.netAmountMinor, "30000");
  assert.deepEqual((await result.upcoming).items, []);
  assert.deepEqual((await result.expired).items, []);
  assert.equal(dispatched("/dashboard-overview").length, 1);
  assert.equal(dispatched("/payments/summary").length, 0);
  assert.equal(dispatched("/membership-deadlines").length, 0);
});

test("the owner setup checklist arrives in the existing overview stream and an older response resolves it as null", async () => {
  const workspace = { user: { id: id(10), email: "staff@example.test" }, organization: currentOrganization, organizationCount: 1, platformAdmin: false };
  const frame = { workspace };
  const checklist = { steps: { gym: false, plan: false, member: false, staff: false, offers: false, insurance: false, fees: false, schedule: false, payment: false }, skippedSteps: [] };
  const fallback = respond;
  respond = ({ url }) => url.endsWith("/dashboard-overview")
    ? overviewResponse(frame, { setupChecklist: checklist })
    : fallback({ url });
  const result = loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: false, showCash: false, showOverdue: false, showSetupChecklist: true });
  assert.equal((await result.workspace).ok, true);
  assert.deepEqual(await result.setupChecklist, checklist);
  assert.equal(await result.upcoming, null);
  assert.equal(dispatched("/dashboard-overview").length, 1);

  calls.length = 0;
  respond = ({ url }) => url.endsWith("/dashboard-overview")
    ? overviewResponse(frame)
    : fallback({ url });
  const legacy = loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: false, showCash: false, showOverdue: false, showSetupChecklist: true });
  assert.equal((await legacy.workspace).ok, true);
  assert.equal(await legacy.setupChecklist, null);
  assert.equal(dispatched("/dashboard-overview").length, 1);
});

test("the overview resolves each section as its line arrives before the stream closes", async () => {
  const encoder = new TextEncoder();
  const fallback = respond;
  const streamReady = Promise.withResolvers();
  const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
  let controller;
  respond = ({ url }) => {
    if (!url.endsWith("/dashboard-overview")) return fallback({ url });
    return new Response(new ReadableStream({
      start(stream) {
        controller = stream;
        streamReady.resolve();
      },
    }), { headers: { "content-type": "application/x-ndjson" } });
  };
  const result = loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: true, showOverdue: false });
  await streamReady.promise;
  let opened;
  let upcoming;
  let expired;
  let summary;
  void result.workspace.then((value) => { opened = value; });
  void result.upcoming.then((value) => { upcoming = value; });
  void result.expired.then((value) => { expired = value; });
  void result.summary.then((value) => { summary = value; });
  try {
    controller.enqueue(encoder.encode(JSON.stringify({
      workspace: { user: { id: id(10), email: "staff@example.test" }, organization: currentOrganization, organizationCount: 1, platformAdmin: false },
    }) + "\n"));
    await nextTurn();
    assert.equal(opened?.ok, true);
    assert.equal(opened?.data.organization.id, ORGANIZATION_ID);

    controller.enqueue(encoder.encode(JSON.stringify({ upcoming: { items: [], hasMore: false } }) + "\n"));
    await nextTurn();
    assert.deepEqual(upcoming?.items, []);
    assert.equal(summary, undefined, "the summary stays pending while its line has not arrived");

    controller.enqueue(encoder.encode(JSON.stringify({ expired: { items: [], hasMore: false } }) + "\n"));
    await nextTurn();
    assert.deepEqual(expired?.items, []);
    assert.equal(summary, undefined);

    controller.enqueue(encoder.encode(JSON.stringify({ summary: summaryPayload() }) + "\n"));
    await nextTurn();
    assert.equal(summary?.today.netAmountMinor, "30000");
    assert.equal(dispatched("/dashboard-overview").length, 1);
  } finally {
    controller.close();
  }
});

test("the overview stream supplies the selected workspace before sections are decided", async () => {
  const fallback = respond;
  const summary = { total: 2, unread: 1, importantAnnouncement: null, refreshAfterMs: 5000 };
  respond = ({ url }) => url.endsWith("/dashboard-overview")
    ? overviewResponse(
      { workspace: { user: { id: id(10), email: "staff@example.test" }, organization: currentOrganization, organizationCount: 1, platformAdmin: false, announcementSummary: summary } },
      { upcoming: { items: [], hasMore: false } },
      { expired: { items: [], hasMore: false } },
      { summary: summaryPayload() },
    )
    : fallback({ url });
  const decision = Promise.withResolvers();
  const result = loadDashboardOverview(ORGANIZATION_ID, null, decision.promise);
  const opened = await result.workspace;
  assert.equal(opened.ok, true);
  assert.equal(opened.data.organization.id, ORGANIZATION_ID);
  assert.deepEqual(opened.data.announcementSummary, { total: 2, unread: 1, important: null, refreshAfterMs: 5000 });
  decision.resolve({ showDeadlines: true, showCash: true, showOverdue: false });
  assert.deepEqual((await result.upcoming).items, []);
  assert.equal((await result.summary).today.netAmountMinor, "30000");
  assert.equal(dispatched("/dashboard-overview").length, 1);
  assert.equal(dispatched("/v1/me/context").length, 0);
});

test("an overview without a workspace frame resolves as unsupported while a 503 resolves as unavailable", async () => {
  const decision = Promise.withResolvers();
  const legacy = loadDashboardOverview(ORGANIZATION_ID, null, decision.promise);
  assert.deepEqual(await legacy.workspace, { ok: false, failure: "unsupported" });
  decision.resolve(null);
  assert.equal(await legacy.upcoming, null);
  assert.equal(await legacy.summary, null);

  const fallback = respond;
  respond = (request) => request.url.endsWith("/dashboard-overview")
    ? Response.json({ code: "SERVICE_UNAVAILABLE", message: "unavailable" }, { status: 503 })
    : fallback(request);
  const failedDecision = Promise.withResolvers();
  const failed = loadDashboardOverview(ORGANIZATION_ID, null, failedDecision.promise);
  assert.deepEqual(await failed.workspace, { ok: false, failure: "unavailable" });
  failedDecision.resolve(null);
  assert.equal(await failed.upcoming, null);
  assert.equal(await failed.summary, null);
});

test("a login entry overview sends no organization header and adopts only a single verified workspace", async () => {
  const summary = { total: 0, unread: 0, importantAnnouncement: null, refreshAfterMs: 5000 };
  const workspace = (overrides = {}) => ({
    user: { id: id(10), email: "staff@example.test" },
    organization: currentOrganization,
    organizationCount: 1,
    platformAdmin: false,
    announcementSummary: summary,
    ...overrides,
  });
  let frame = workspace();
  respond = ({ url }) => url.endsWith("/dashboard-overview?entry=login")
    ? overviewResponse({ workspace: frame }, { upcoming: { items: [], hasMore: false } }, { expired: { items: [], hasMore: false } }, { summary: summaryPayload() })
    : Response.json({ code: "UNEXPECTED" }, { status: 500 });
  const decision = Promise.withResolvers();
  const result = loadDashboardOverview(null, null, decision.promise);
  const opened = await result.workspace;
  assert.equal(opened.ok, true);
  assert.equal(opened.data.organization.id, ORGANIZATION_ID);
  assert.deepEqual(opened.data.announcementSummary, { total: 0, unread: 0, important: null, refreshAfterMs: 5000 });
  decision.resolve({ showDeadlines: true, showCash: true, showOverdue: false });
  assert.equal((await result.summary).today.netAmountMinor, "30000");
  const [call] = dispatched("/dashboard-overview");
  assert.equal(new URL(call.url).search, "?entry=login");
  assert.equal(call.headers["x-organization-id"], undefined);
  assert.equal(calls.length, 1, "no context or count request accompanies the login entry");

  for (const rejected of [
    workspace({ organizationCount: 2 }),
    workspace({ platformAdmin: true }),
    workspace({ user: { id: id(11), email: "other@example.test" } }),
    workspace({ organization: { ...currentOrganization, id: "not-a-uuid" } }),
  ]) {
    frame = rejected;
    const refused = Promise.withResolvers();
    const attempt = loadDashboardOverview(null, null, refused.promise);
    assert.deepEqual(await attempt.workspace, { ok: false, failure: "unsupported" });
    refused.resolve(null);
    assert.equal(await attempt.summary, null);
  }
});

test("a login entry route record resolves to an allowlisted destination without section data", async () => {
  let route = "choose";
  respond = ({ url }) => url.endsWith("/dashboard-overview?entry=login")
    ? overviewResponse({ route }, { summary: summaryPayload() })
    : Response.json({ code: "UNEXPECTED" }, { status: 500 });
  for (const expected of ["start", "admin", "choose", "no-access"]) {
    route = expected;
    const decision = Promise.withResolvers();
    const result = loadDashboardOverview(null, null, decision.promise);
    assert.deepEqual(await result.workspace, { ok: false, failure: "route", route: expected });
    decision.resolve(null);
    assert.equal(await result.summary, null);
  }
  for (const untrusted of ["https://untrusted.invalid", "/dashboard", "constructor", 1]) {
    route = untrusted;
    const decision = Promise.withResolvers();
    const result = loadDashboardOverview(null, null, decision.promise);
    assert.deepEqual(await result.workspace, { ok: false, failure: "unsupported" });
    decision.resolve(null);
  }

  respond = ({ url }) => url.endsWith("/dashboard-overview")
    ? overviewResponse({ route: "admin" }, { upcoming: { items: [], hasMore: false } })
    : Response.json({});
  const selected = Promise.withResolvers();
  const explicit = loadDashboardOverview(ORGANIZATION_ID, null, selected.promise);
  assert.deepEqual(await explicit.workspace, { ok: false, failure: "unsupported" }, "an explicit selection never follows a route record");
  selected.resolve(null);
});

test("a login entry outage resolves unavailable and starts no second request", async () => {
  respond = ({ url }) => url.endsWith("/dashboard-overview?entry=login")
    ? Response.json({ code: "SERVICE_UNAVAILABLE", message: "unavailable" }, { status: 503 })
    : Response.json({ code: "UNEXPECTED" }, { status: 500 });
  const decision = Promise.withResolvers();
  const result = loadDashboardOverview(null, null, decision.promise);
  assert.deepEqual(await result.workspace, { ok: false, failure: "unavailable" });
  decision.resolve(null);
  assert.equal(await result.upcoming, null);
  assert.equal(calls.length, 1);
});

test("an overview with a malformed workspace frame resolves as unsupported", async () => {
  respond = (request) => request.url.endsWith("/dashboard-overview")
    ? overviewResponse({ workspace: "bad" }, { upcoming: { items: [], hasMore: false } })
    : Response.json({});
  const decision = Promise.withResolvers();
  const result = loadDashboardOverview(ORGANIZATION_ID, null, decision.promise);
  assert.deepEqual(await result.workspace, { ok: false, failure: "unsupported" });
  decision.resolve({ showDeadlines: true, showCash: false, showOverdue: false });
  assert.equal(await result.summary, null);
});

test("Manager and custom non-revenue roles discard summary fields", async () => {
  for (const role of [
    organization({ role: "manager" }),
    custom(["payments.collect", "periods.read", "memberships.read", "members.read"]),
  ]) {
    currentOrganization = role;
    assert.equal(canReadCashSummary(role), false);
    const result = loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: canReadCashSummary(role), showOverdue: false });
    assert.deepEqual((await result.upcoming).items, []);
    assert.equal(await result.summary, null);
  }
});

async function attributedSections(load) {
  const records = [];
  const listener = (message) => records.push(message);
  const sectionChannel = diagnosticsChannel("gymtrack.web.dashboard");
  sectionChannel.subscribe(listener);
  try {
    const result = load();
    const values = await Promise.all([result.upcoming, result.expired, result.summary]);
    await result.workspace;
    await new Promise((resolve) => setImmediate(resolve));
    for (const record of records) {
      assert.deepEqual(Object.keys(record).sort(), ["durationMs", "requestId", "section", "outcome"].sort());
      assert.ok(Number.isFinite(record.durationMs));
    }
    return { values, records, outcomes: Object.fromEntries(records.map((record) => [record.section, record.outcome])) };
  } finally {
    sectionChannel.unsubscribe(listener);
  }
}

test("an invalid, degraded or omitted section leaves valid sibling data available and is attributed", async () => {
  const fallback = respond;
  respond = ({ url }) => url.endsWith("/dashboard-overview")
    ? overviewResponse({ upcoming: { items: [], hasMore: false } }, { expired: null }, { summary: {} })
    : fallback({ url });
  const { values: [upcoming, expired, summary], outcomes } = await attributedSections(
    () => loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: true, showOverdue: false }),
  );
  assert.deepEqual(upcoming.items, []);
  assert.equal(expired, null);
  assert.equal(summary, null);
  assert.deepEqual(outcomes, { upcoming: "ok", expired: "degraded", summary: "invalid" });

  respond = ({ url }) => url.endsWith("/dashboard-overview")
    ? overviewResponse({ upcoming: { items: [], hasMore: false } })
    : fallback({ url });
  const omitted = await attributedSections(
    () => loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: false, showOverdue: false }),
  );
  assert.deepEqual(omitted.outcomes, { upcoming: "ok", expired: "missing" });
});

test("refused overviews carry no data and emit no section telemetry", async () => {
  const fallback = respond;
  for (const status of [401, 403]) {
    respond = ({ url }) => url.endsWith("/dashboard-overview")
      ? Response.json({ code: status === 401 ? "SESSION_INVALIDATED" : "FORBIDDEN", message: "refused" }, { status })
      : fallback({ url });
    const { values, records } = await attributedSections(
      () => loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: true, showOverdue: false }),
    );
    assert.deepEqual(values, [null, null, null]);
    assert.deepEqual(records, [], status + " is a refusal, not a missing section");
  }
  respond = fallback;
  const mismatch = await attributedSections(
    () => loadDashboardOverview(ORGANIZATION_ID, id(11), { showDeadlines: true, showCash: true, showOverdue: false }),
  );
  assert.deepEqual(mismatch.values, [null, null, null]);
  assert.deepEqual(mismatch.records, []);
  const signedIn = globalThis.__ledgerProbe.auth;
  globalThis.__ledgerProbe.auth = { user: null, accessToken: null };
  try {
    const signedOut = await attributedSections(
      () => loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: true, showOverdue: false }),
    );
    assert.deepEqual(signedOut.values, [null, null, null]);
    assert.deepEqual(signedOut.records, []);
  } finally {
    globalThis.__ledgerProbe.auth = signedIn;
  }
  assert.equal(dispatched("/dashboard-overview").length, 2);
});

test("an authorized overview that fails or is interrupted reports each unread section missing exactly once", async () => {
  const fallback = respond;
  respond = ({ url }) => url.endsWith("/dashboard-overview")
    ? Response.json({ code: "SERVICE_UNAVAILABLE", message: "unavailable" }, { status: 503 })
    : fallback({ url });
  const failed = await attributedSections(
    () => loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: true, showOverdue: false }),
  );
  assert.deepEqual(failed.values, [null, null, null]);
  assert.deepEqual(failed.outcomes, { upcoming: "missing", expired: "missing", summary: "missing" });
  assert.equal(failed.records.length, 3);

  const lines = [
    { upcoming: { items: [], hasMore: false } },
    { upcoming: null },
    { expired: { items: [], hasMore: false } },
    { expired: { items: [], hasMore: false } },
  ].map((line) => new TextEncoder().encode(JSON.stringify(line) + "\n"));
  respond = ({ url }) => url.endsWith("/dashboard-overview")
    ? new Response(new ReadableStream({
      pull(controller) {
        const next = lines.shift();
        if (next) controller.enqueue(next);
        else controller.error(new Error("connection reset"));
      },
    }, { highWaterMark: 0 }), { headers: { "content-type": "application/x-ndjson" } })
    : fallback({ url });
  const interrupted = await attributedSections(
    () => loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: true, showOverdue: false }),
  );
  assert.deepEqual(interrupted.values[0].items, []);
  assert.deepEqual(interrupted.values[1].items, []);
  assert.equal(interrupted.values[2], null);
  assert.deepEqual(interrupted.records.map((record) => [record.section, record.outcome]),
    [["upcoming", "ok"], ["expired", "ok"], ["summary", "missing"]]);
});

test("a deferred overview starts before its decision and keeps only the granted sections", async () => {
  const decision = Promise.withResolvers();
  const started = Promise.withResolvers();
  const fallback = respond;
  respond = (request) => {
    if (request.url.endsWith("/dashboard-overview")) started.resolve();
    return fallback(request);
  };
  const result = loadDashboardOverview(
    ORGANIZATION_ID,
    decision.promise.then((value) => value?.identityId ?? null),
    decision.promise.then((value) => value?.sections ?? null),
  );
  await started.promise;
  assert.equal(dispatched("/dashboard-overview").length, 1, "the overview is in flight before its decision");
  decision.resolve({ identityId: id(10), sections: { showDeadlines: true, showCash: false, showOverdue: false } });
  assert.deepEqual((await result.upcoming).items, []);
  assert.equal(await result.summary, null, "an ungranted section is discarded");
});

test("a refused or foreign deferred decision aborts the overview without data", async () => {
  let signal;
  const fallback = respond;
  const foreign = { identityId: id(11), sections: { showDeadlines: true, showCash: true, showOverdue: false } };
  for (const [value, unavailable] of [[null, false], [foreign, false], [foreign, true]]) {
    respond = (request) => {
      if (!request.url.endsWith("/dashboard-overview")) return fallback(request);
      signal = request.signal;
      return unavailable ? Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 }) : fallback(request);
    };
    const decision = Promise.withResolvers();
    const { values, records } = await attributedSections(() => {
      const result = loadDashboardOverview(
        ORGANIZATION_ID,
        decision.promise.then((next) => next?.identityId ?? null),
        decision.promise.then((next) => next?.sections ?? null),
      );
      decision.resolve(value);
      return result;
    });
    assert.deepEqual(values, [null, null, null]);
    assert.deepEqual(records, []);
  }
  assert.ok(signal, "the overview was dispatched before the decision");
});

test("a deferred identity mismatch stays refused when cancelling an errored overview body rejects", async () => {
  const fallback = respond;
  respond = (request) => {
    if (!request.url.endsWith("/dashboard-overview")) return fallback(request);
    return new Response(new ReadableStream({
      start(controller) {
        controller.error(new Error("connection reset"));
      },
    }), { headers: { "content-type": "application/x-ndjson" } });
  };
  try {
    const decision = Promise.withResolvers();
    const { values, records } = await attributedSections(() => {
      const result = loadDashboardOverview(
        ORGANIZATION_ID,
        decision.promise.then((next) => next?.identityId ?? null),
        decision.promise.then((next) => next?.sections ?? null),
      );
      decision.resolve({ identityId: id(11), sections: { showDeadlines: true, showCash: true, showOverdue: false } });
      return result;
    });
    assert.deepEqual(values, [null, null, null]);
    assert.deepEqual(records, [], "a refused overview emits nothing even when cancellation rejects");
  } finally {
    respond = fallback;
  }
});

test("the ledger list carries the site and assistant filters", async () => {
  const result = await listPayments(ORGANIZATION_ID, { recordedByAuthUserId: id(3), receivedFrom: "2026-11-01" }, 0);
  assert.equal(result.ok, true);
  const sent = dispatched("/payments?")[0];
  assert.match(sent.url, new RegExp(`recordedByAuthUserId=${id(3)}`));
  assert.match(sent.url, /receivedFrom=2026-11-01/);
});

test("a non-owner is refused the ledger list", async () => {
  currentOrganization = organization({ role: "manager" });
  const result = await listPayments(ORGANIZATION_ID, {}, 0);
  assert.equal(result.ok, false, "the manager's ledger payload is discarded");
  assert.equal("data" in result, false);
});

test("listing payments makes no eager staff calls", async () => {
  const result = await listPayments(ORGANIZATION_ID, {}, 0);
  assert.equal(result.ok, true);
  assert.equal(dispatched("/staff?").length, 0);
});

test("resolveLedgerCollector normalizes UUID casing and returns the matching collector", async () => {
  const mixedId = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get("authUserId"), mixedId.toUpperCase());
      return Response.json({ items: [staffMember(3, { authUserId: mixedId })], limit: 1, offset: 0, hasMore: false });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await resolveLedgerCollector(ORGANIZATION_ID, mixedId.toUpperCase());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.collector, { authUserId: mixedId, label: "Assistant 3" });
});

test("collector filter identifies an owner without displaying an email address", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return staffPage([staffMember(7, { role: "owner", displayName: null, contactEmail: "private@example.test" })], 0, false);
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: "Owner", offset: 0 });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.items[0].label, "Propriétaire");
  assert.ok(result.items[0].detail.includes(id(107)));
  assert.equal(JSON.stringify(result).includes("private@example.test"), false);
});

test("resolveLedgerCollector resolves a historical deactivated collector", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return Response.json({ items: [staffMember(7, { status: "deactivated", revokedAt: "2026-06-01T00:00:00.000Z" })], limit: 1, offset: 0, hasMore: false });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await resolveLedgerCollector(ORGANIZATION_ID, id(107));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.collector?.authUserId, id(107));
});

test("resolveLedgerCollector propagates lookup failures", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return Response.json({ code: "FORBIDDEN", message: "forbidden" }, { status: 403 });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await resolveLedgerCollector(ORGANIZATION_ID, id(3));
  assert.equal(result.ok, false);
  assert.equal("collector" in result, false);
});

test("resolveLedgerCollector is refused for a non-owner", async () => {
  currentOrganization = organization({ role: "manager" });
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return Response.json({ code: "FORBIDDEN", message: "forbidden" }, { status: 403 });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await resolveLedgerCollector(ORGANIZATION_ID, id(3));
  assert.equal(result.ok, false);
  assert.equal("collector" in result, false);
});

test("resolveLedgerCollector uses the selected organization", async () => {
  const otherOrganizationId = id(5);
  const otherOrganization = organization({ id: otherOrganizationId });
  currentOrganization = otherOrganization;
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return Response.json({ items: [], limit: 1, offset: 0, hasMore: false });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await resolveLedgerCollector(otherOrganizationId, id(3));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.collector, null);
});

test("searchLedgerCollectors pages on demand and keeps deactivated collectors", async () => {
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    const parsed = new URL(url);
    const offset = Number(parsed.searchParams.get("offset") ?? "0");
    if (offset === 0) {
      return staffPage([
        staffMember(21, { status: "deactivated", revokedAt: "2026-06-01T00:00:00.000Z" }),
        staffMember(22),
      ], 0, true);
    }
    if (offset === 100) {
      return staffPage([staffMember(23)], 100, false);
    }
    throw new Error("unexpected staff page " + url);
  };
  const first = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: "", offset: 0 });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.hasMore, true);
  assert.equal(first.items.length, 2);
  const second = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: "", offset: 100 });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.hasMore, false);
  assert.equal(second.items.length, 1);
});

test("collector search forwards literal terms and uses the API's filtered page", async () => {
  const defaultRespond = respond;
  respond = (request) => {
    if (!request.url.includes("/staff?")) return defaultRespond(request);
    const params = new URL(request.url).searchParams;
    assert.equal(params.get("q"), "%_!&+");
    assert.equal(params.get("offset"), "100");
    return staffPage([staffMember(22)], 100, false);
  };
  const result = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: " %_!&+ ", offset: 100 });
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 1);
  assert.equal(result.hasMore, false);
});

test("collector search relays cancellation to a slow upstream fetch and the next search succeeds", async () => {
  const first = new AbortController();
  const upstream = Promise.withResolvers();
  const defaultRespond = respond;
  let staffCalls = 0;
  respond = (request) => {
    if (!request.url.includes("/staff?")) return defaultRespond(request);
    if (++staffCalls > 1) return staffPage([staffMember(22)]);
    upstream.resolve(request.signal);
    return new Promise((resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
      first.signal.addEventListener("abort", () => resolve(staffPage([staffMember(21)])), { once: true });
    });
  };
  const search = (query, signal) => postCollectorSearch(new Request("https://web.example.test/collector-search", {
    method: "POST",
    body: JSON.stringify({ organizationId: ORGANIZATION_ID, query, offset: 0 }),
    signal,
  }));

  const superseded = search("21", first.signal);
  const upstreamSignal = await upstream.promise;
  assert.equal(upstreamSignal.aborted, false);
  first.abort();
  await superseded;
  assert.equal(upstreamSignal.aborted, true);

  const latest = await search("22");
  const outcome = await latest.json();
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.items.map(({ value }) => value), [staffMember(22).authUserId]);
});

test("an already cancelled collector search makes no upstream request", async () => {
  await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: "", offset: 0 }, AbortSignal.abort());
  assert.deepEqual(calls, []);
});

test("searchLedgerCollectors is refused for a non-owner", async () => {
  currentOrganization = organization({ role: "manager" });
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({ user: { id: id(10), email: "staff@example.test" }, organizations: [currentOrganization], platformAdmin: false });
    }
    if (url.includes("/staff?")) {
      return Response.json({ code: "FORBIDDEN", message: "forbidden" }, { status: 403 });
    }
    throw new Error("unexpected dispatch to " + url);
  };
  const result = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: "", offset: 0 });
  assert.equal(result.ok, false);
  assert.equal("items" in result, false);
});

test("one collector lookup issues one authorized staff request with no context or workspace projection", async () => {
  const result = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID.toUpperCase(), query: "Assistant", offset: 0 });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(new URL(call.url).pathname, "/staff");
  assert.equal(new URL(call.url).searchParams.has("excludeOwner"), false, "Caisse still names cash the Owner collected");
  const headers = Object.fromEntries(Object.entries(call.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  assert.equal(headers["x-organization-id"], ORGANIZATION_ID);
  assert.equal(headers.authorization, "Bearer verified-token");
  assert.equal("x-gymtrack-workspace" in headers, false);
});

test("collector lookup fails closed for missing sessions, wrong identities, revoked roles and switched tenants", async () => {
  const signedIn = globalThis.__ledgerProbe.auth;
  const cases = [
    { auth: { user: null, accessToken: null }, staff: null, dispatches: 0 },
    { auth: { user: signedIn.user, accessToken: signedIn.accessToken, failure: "unavailable" }, staff: null, dispatches: 0 },
    { auth: signedIn, staff: () => Response.json({ code: "UNAUTHENTICATED" }, { status: 401 }), dispatches: 1 },
    { auth: signedIn, staff: () => Response.json({ code: "FORBIDDEN" }, { status: 403 }), dispatches: 1 },
    { auth: signedIn, staff: () => staffPage([staffMember(22, { organizationId: id(5) })]), dispatches: 1 },
  ];
  try {
    for (const { auth, staff, dispatches } of cases) {
      calls.length = 0;
      globalThis.__ledgerProbe.auth = auth;
      respond = ({ url }) => {
        if (staff && url.includes("/staff?")) return staff();
        throw new Error("unexpected dispatch to " + url);
      };
      const result = await searchLedgerCollectors({ organizationId: ORGANIZATION_ID, query: "", offset: 0 });
      assert.equal(result.ok, false);
      assert.equal("items" in result, false);
      assert.equal(calls.length, dispatches);
    }
  } finally {
    globalThis.__ledgerProbe.auth = signedIn;
  }
});

test("resolveLedgerCollector keeps a held old-organization lookup from shadowing a newer one", async () => {
  const otherOrganizationId = id(5);
  const otherOrganization = organization({ id: otherOrganizationId });
  extraOrganizations = [otherOrganization];

  let releaseFirst = () => {};
  const heldFirst = new Promise(resolve => { releaseFirst = resolve; });
  let resolveFirstStarted = () => {};
  const firstStarted = new Promise(resolve => { resolveFirstStarted = resolve; });
  let staffCalls = 0;

  respond = async ({ url, headers }) => {
    if (url.endsWith("/v1/me/context")) {
      return Response.json({
        user: { id: id(10), email: "staff@example.test" },
        organizations: [currentOrganization, otherOrganization],
        platformAdmin: false,
      });
    }
    if (url.includes("/staff?")) {
      staffCalls += 1;
      const callNo = staffCalls;
      const organizationId = new Headers(headers ?? {}).get("x-organization-id");
      if (callNo === 1) {
        resolveFirstStarted();
        await heldFirst;
      }
      const authUserId = organizationId === otherOrganizationId.toLowerCase() ? id(200) : id(100);
      return Response.json({ items: [staffMember(1, { authUserId, organizationId })], limit: 1, offset: 0, hasMore: false });
    }
    throw new Error("unexpected dispatch to " + url);
  };

  currentOrganization = organization();
  const firstPromise = resolveLedgerCollector(ORGANIZATION_ID, id(100));
  try {
    await firstStarted;
    const second = await resolveLedgerCollector(otherOrganizationId, id(200));
    assert.equal(second.ok, true, JSON.stringify(second));
    if (second.ok) assert.equal(second.collector?.authUserId, id(200));
    releaseFirst();
    const first = await firstPromise;
    assert.equal(first.ok, true);
    if (first.ok) assert.equal(first.collector?.authUserId, id(100));
  } finally {
    releaseFirst();
  }
});

after(() => {
  globalThis.fetch = realFetch;
});

test("the overdue section is delivered, attributed and kept apart from its siblings", async () => {
  const fallback = respond;
  const overdueRow = {
    membershipId: id(70), memberId: id(72), siteId: id(2), amountMinor: "30000", periodId: id(71), name: "Late Member", firstName: "Late", memberCode: "124", memberNumber: "GT-000123", phone: null,
    site: "Centre", plan: null, date: "2026-11-22", paymentState: "overdue",
  };
  const page = { items: [], hasMore: false };
  const read = async (overdue, showOverdue = true) => {
    respond = ({ url }) => url.endsWith("/dashboard-overview")
      ? overviewResponse({ upcoming: page }, { expired: page }, ...(overdue === undefined ? [] : [{ overdue }]))
      : fallback({ url });
    let list;
    const { values: [upcoming, expired], outcomes } = await attributedSections(() => {
      const overview = loadDashboardOverview(ORGANIZATION_ID, id(10), { showDeadlines: true, showCash: false, showOverdue });
      list = overview.overdue;
      return overview;
    });
    assert.deepEqual([upcoming.items, expired.items], [[], []]);
    return { list: await list, outcome: outcomes.overdue };
  };
  const delivered = await read({ items: [overdueRow], hasMore: true });
  assert.deepEqual(delivered, { list: { items: [{ ...overdueRow, imported: false }], hasMore: true }, outcome: "ok" });
  assert.deepEqual(await read(null), { list: null, outcome: "degraded" });
  assert.deepEqual(await read({ items: "none" }), { list: null, outcome: "invalid" });
  assert.deepEqual(await read(undefined), { list: null, outcome: "missing" });
  assert.deepEqual(await read({ items: [overdueRow], hasMore: false }, false), { list: null, outcome: undefined });
});
