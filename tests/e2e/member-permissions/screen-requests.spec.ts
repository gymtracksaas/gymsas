import { randomUUID } from "node:crypto";
import type { Frame, Page, Request, TestInfo } from "@playwright/test";

import { test as journeyTest, expect } from "./journey-fixtures.ts";
import { choosePayment, signIn, signOut } from "./browser-steps.ts";
import { FIXTURE_PASSWORD, LOCAL_ADMIN_KEY, LOCAL_AUTH_URL } from "./local-auth-server.ts";
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_API_URL, LOCAL_WEB_URL } from "./local-harness.ts";
import { BudgetReport, REQUEST_BUDGETS, RequestRecorder, budgetViolations, evaluateBudgets } from "./request-budget.ts";

type Completion = { method: string; path: string; status: number };
type ApiEvent = { phase: "start" | "end"; path: string };
type Hold = { path: string; gate: Promise<void> };
type Fault = { path: string; status: number; method?: string };

type ApiSink = { recorder?: RequestRecorder };

const test = journeyTest.extend<{}, { completions: Completion[]; events: ApiEvent[]; holds: Hold[]; faults: Fault[]; apiSink: ApiSink }>({
  completions: [[], { scope: "worker" }],
  events: [[], { scope: "worker" }],
  holds: [[], { scope: "worker" }],
  faults: [[], { scope: "worker" }],
  apiSink: [{}, { scope: "worker" }],
  webApiResponseStatus: [async ({ events, holds, faults, apiSink }, use) => {
    await use(async ({ method, path }) => {
      events.push({ phase: "start", path });
      apiSink.recorder?.apiStarted({ method, path });
      const held = method === "GET" ? holds.find(hold => pathOnly(path) === hold.path) : undefined;
      if (held) await held.gate;
      const fault = faults.findIndex(item => (item.method ?? "GET") === method && pathOnly(path) === item.path);
      return fault < 0 ? undefined : faults.splice(fault, 1)[0]!.status;
    });
  }, { scope: "worker" }],
  webApiResponseCompletion: [async ({ completions, events, apiSink }, use) => {
    await use((completion) => {
      completions.push(completion);
      events.push({ phase: "end", path: completion.path });
      apiSink.recorder?.apiFinished(completion);
    });
  }, { scope: "worker" }],
  webApiRequestAborted: [async ({ apiSink }, use) => {
    await use((request) => {
      apiSink.recorder?.apiAborted(request);
    });
  }, { scope: "worker" }],
});

const budgetTest = test.extend<{ budget: { recorder: RequestRecorder; report: BudgetReport } }>({
  budget: async ({ page, acceptance, apiSink }, use, testInfo) => {
    const recorder = new RequestRecorder();
    const report = new BudgetReport(recorder);
    apiSink.recorder = recorder;
    const stop = recorder.observe(page, acceptance.auth);
    try {
      await use({ recorder, report });
    } finally {
      stop();
      apiSink.recorder = undefined;
      await report.attach(testInfo);
    }
  },
});

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(240_000);

const owner = JOURNEY_FIXTURES.owner;
const site = JOURNEY_SITES.primary;
const CONTEXT = "/v1/me/context";

function scoped(path: string): string {
  return `${LOCAL_WEB_URL}${path}${path.includes("?") ? "&" : "?"}organization=${encodeURIComponent(owner.organizationId)}`;
}

function pathOnly(path: string): string {
  return path.split("?", 1)[0]!.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id");
}

async function settled(completions: Completion[]): Promise<void> {
  let previous = -1;
  await expect.poll(() => {
    const stable = previous === completions.length;
    previous = completions.length;
    return stable;
  }, { intervals: [400], timeout: 30_000 }).toBe(true);
}

async function record(completions: Completion[], run: () => Promise<void>): Promise<Completion[]> {
  await settled(completions);
  const start = completions.length;
  await run();
  await settled(completions);
  return completions.slice(start);
}

type Measurement = { screen: string; pass: number; navigation: "document"; calls: string[]; contextCalls: number; elapsedMs: number };

const PASSES = 3;

async function measure(completions: Completion[], page: Page, path: string, heading: string | RegExp, ...awaitPaths: string[]) {
  const start = completions.length;
  const started = performance.now();
  await open(page, path, heading);
  const visibleMs = Math.round(performance.now() - started);
  if (awaitPaths.length) {
    await expect.poll(() => {
      const completePaths = new Set(completions.slice(start).map(({ path }) => pathOnly(path)));
      return awaitPaths.every(expected => completePaths.has(expected));
    }, { timeout: 30_000 }).toBe(true);
  }
  await settled(completions);
  return { calls: completions.slice(start), visibleMs };
}

async function attachMeasurements(testInfo: TestInfo, measurements: Measurement[]): Promise<void> {
  await testInfo.attach("screen-request-budget.json", {
    body: JSON.stringify({ project: testInfo.project.name, measurements }, null, 2),
    contentType: "application/json",
  });
}

function seed(acceptance: { harness: { adminSql: (statement: string) => void } }) {
  const stamp = randomUUID().slice(0, 8);
  const ids = { memberId: randomUUID(), planId: randomUUID(), membershipId: randomUUID(), stamp };
  acceptance.harness.adminSql(`
    INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
    VALUES ('${ids.memberId}', '${owner.organizationId}', '${site.id}', 'Budget${stamp}', 'Member', 'active');
    INSERT INTO app.membership_plans (id, organization_id, name, duration_months, price, currency, is_active)
    VALUES ('${ids.planId}', '${owner.organizationId}', 'Budget ${stamp}', 1, 100, 'MAD', true);
    INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
    VALUES ('${ids.membershipId}', '${owner.organizationId}', '${site.id}', '${ids.memberId}', '${ids.planId}', CURRENT_DATE - 1, CURRENT_DATE + 30, 'active');
  `);
  return ids;
}

async function open(page: Page, path: string, heading: string | RegExp): Promise<void> {
  const response = await page.goto(scoped(path));
  expect(response?.status(), `${path} responds successfully`).toBeLessThan(400);
  await expect(page.getByRole("heading", { level: 1, name: heading }).first()).toBeVisible();
}

test("each staff screen stays inside its request budget", async ({ page, acceptance, completions, events }, testInfo) => {
  const { memberId, planId, membershipId, stamp } = seed(acceptance);
  await signIn(page, owner);
  await expect.poll(() => completions.some(({ path }) => pathOnly(path) === "/dashboard-overview"), { timeout: 30_000 }).toBe(true);

  const screens: { path: string; heading: string | RegExp; budget: string[]; bell?: 0 }[] = [
    { path: "/dashboard/members", heading: "Membres", budget: ["GET /members"] },
    { path: `/dashboard/members/${memberId}`, heading: `Budget${stamp} Member`, budget: ["GET /members/:id", "GET /memberships", "GET /membership-periods"] },
    { path: `/dashboard/members/${memberId}/edit`, heading: "Modifier le membre", budget: ["GET /members/:id"] },
    { path: "/dashboard/members/register", heading: "Nouveau membre et encaissement", budget: ["GET /membership-plans"] },
    { path: "/dashboard/plans", heading: "Formules", budget: ["GET /membership-plans"], bell: 0 },
    { path: `/dashboard/plans/${planId}`, heading: `Budget ${stamp}`, budget: ["GET /membership-plans/:id"] },
    { path: `/dashboard/plans/${planId}/edit`, heading: "Modifier la formule", budget: ["GET /membership-plans/:id"] },
    { path: "/dashboard/promotions", heading: "Promotions", budget: ["GET /offers"], bell: 0 },
    { path: "/dashboard/fees", heading: "Frais", budget: ["GET /fees"], bell: 0 },
    { path: "/dashboard/memberships", heading: "Abonnements", budget: ["GET /memberships"], bell: 0 },
    { path: `/dashboard/memberships/${membershipId}`, heading: "Détails de l’abonnement", budget: ["GET /memberships/:id", "GET /membership-periods"] },
    { path: "/dashboard/payments", heading: "Caisse", budget: ["GET /payments/ledger-stream"], bell: 0 },
    { path: `/dashboard/payments?recordedByAuthUserId=${owner.userId}`, heading: "Caisse", budget: ["GET /payments/ledger-stream"], bell: 0 },
    { path: `/dashboard/payments?recordedByAuthUserId=${owner.userId}&receivedFrom=2099-01-01`, heading: "Caisse", budget: ["GET /payments/ledger-stream"], bell: 0 },
    { path: "/dashboard/deadlines", heading: "Échéances", budget: ["GET /membership-deadlines"], bell: 0 },
    { path: "/dashboard/closures", heading: "Fermetures", budget: ["GET /closures"], bell: 0 },
    { path: "/dashboard/staff", heading: "Équipe", budget: ["GET /staff"], bell: 0 },
    { path: "/dashboard/roles", heading: "Rôles", budget: ["GET /staff-roles"] },
    { path: "/dashboard/roles/new", heading: "Créer un rôle", budget: ["GET /staff-roles/permissions"] },
    { path: "/dashboard/sites", heading: "Sites", budget: ["GET /sites"], bell: 0 },
    { path: "/dashboard/messages", heading: "Messages WhatsApp", budget: ["GET /message-texts"], bell: 0 },
    { path: "/dashboard/history", heading: "Historique", budget: ["GET /history"], bell: 0 },
    { path: `/dashboard/history?actorAuthUserId=${owner.userId}`, heading: "Historique", budget: ["GET /history"], bell: 0 },
    { path: "/dashboard/report", heading: "Rapport mensuel", budget: ["GET /monthly-report"], bell: 0 },
    { path: `/dashboard/report/list?month=${new Date().toISOString().slice(0, 7)}&number=registrations`, heading: "Inscriptions", budget: ["GET /monthly-report/list"], bell: 0 },
  ];

  const measurements: Measurement[] = [];
  await settled(completions);
  for (let pass = 0; pass < PASSES; pass += 1) {
    for (const screen of screens) {
      const { calls, visibleMs } = await measure(completions, page, screen.path, screen.heading, ...screen.budget.map(label => label.split(" ", 2)[1]!));
      const labels = calls.map(({ method, path }) => `${method} ${pathOnly(path)}`);
      const contextCalls = calls.filter(({ path }) => path.startsWith(CONTEXT)).length;
      measurements.push({ screen: pathOnly(screen.path), pass, navigation: "document", calls: labels, contextCalls, elapsedMs: visibleMs });
      expect(contextCalls, `${screen.path} context reads`).toBe(screen.budget.includes(`GET ${CONTEXT}`) ? 1 : 0);
      expect(calls.every(({ status }) => status < 400), `${screen.path} has no failed API call`).toBe(true);
      for (const expected of screen.budget) {
        expect(labels.filter((label) => label === expected), `${screen.path} reads ${expected} once`).toHaveLength(1);
      }
      const feedReads = labels.filter(label => label === "GET /announcements/count");
      if (screen.bell === 0) expect(feedReads, `${screen.path} seeds the bell badge from its workspace projection`).toHaveLength(0);
      else expect(feedReads.length, "at most one shared bell badge per document").toBeLessThanOrEqual(1);
      expect(labels.filter(label => label === "GET /announcements"), "no idle full-feed read").toHaveLength(0);
      expect(labels.length - feedReads.length, `${screen.path} stays inside its request budget: ${labels.join(", ")}`).toBeLessThanOrEqual(screen.budget.length);
    }

    const eventStart = events.length;
    const { calls: dashboardCalls, visibleMs } = await measure(completions, page, "/dashboard", owner.organizationName!, "/dashboard-overview");
    const dashboardEvents = events.slice(eventStart);
    const overviewStarted = dashboardEvents.findIndex(({ phase, path }) => phase === "start" && pathOnly(path) === "/dashboard-overview");
    expect(overviewStarted, "the dashboard overview starts").toBeGreaterThanOrEqual(0);
    measurements.push({
      screen: "/dashboard",
      pass,
      navigation: "document",
      calls: dashboardCalls.map(({ method, path }) => `${method} ${pathOnly(path)}`),
      contextCalls: dashboardCalls.filter(({ path }) => path.startsWith(CONTEXT)).length,
      elapsedMs: visibleMs,
    });
    expect(dashboardCalls.filter(({ path }) => path.startsWith(CONTEXT)), "a single-gym scoped dashboard takes its workspace from the overview stream").toHaveLength(0);
    expect(dashboardCalls.filter(({ path }) => pathOnly(path) === "/announcements/count"), "the dashboard seeds the bell badge from the streamed workspace").toHaveLength(0);
    expect(dashboardCalls.filter(({ path }) => pathOnly(path) === "/dashboard-overview"), "the dashboard streams one overview").toHaveLength(1);
  }

  await attachMeasurements(testInfo, measurements);
});

async function followNavigation(page: Page, name: string): Promise<void> {
  const menu = page.getByRole("button", { name: "Ouvrir le menu", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name, exact: true }).filter({ visible: true }).first().click();
}

function hold(holds: Hold[], path: string): () => void {
  let release!: () => void;
  const entry: Hold = { path, gate: new Promise<void>(resolve => { release = resolve; }) };
  holds.push(entry);
  return () => {
    const index = holds.indexOf(entry);
    if (index >= 0) holds.splice(index, 1);
    release();
  };
}

test("held list reads show neutral loading feedback before protected content", async ({ page, holds }, testInfo) => {
  const screens = [
    { path: "/dashboard/payments", read: "/payments/ledger-stream", heading: "Caisse", link: "Caisse" },
    { path: "/dashboard/members", read: "/members", heading: "Membres", link: "Membres" },
    { path: "/dashboard/deadlines", read: "/membership-deadlines", heading: "Échéances", link: "Échéances" },
    { path: "/dashboard/roles", read: "/staff-roles", heading: "Rôles", link: "Rôles" },
  ];
  const feedback: { screen: string; navigation: string; feedbackMs: number; contentMs: number }[] = [];
  await signIn(page, owner);
  for (const screen of screens) {
    for (const navigation of ["document", "link"] as const) {
      if (navigation === "link") await open(page, "/dashboard/sites", "Sites");
      const release = hold(holds, screen.read);
      try {
        const started = performance.now();
        if (navigation === "document") await page.goto(scoped(screen.path), { waitUntil: "commit" });
        else await followNavigation(page, screen.link);
        await expect(page.locator("main[aria-busy='true']"), `${screen.path} ${navigation} shows loading feedback`).toBeVisible();
        const feedbackMs = Math.round(performance.now() - started);
        await expect(page.getByRole("heading", { level: 1, name: screen.heading, exact: true }), `${screen.path} withholds content until its read settles`).toHaveCount(0);
        await expect(page.getByRole("combobox"), `${screen.path} withholds protected controls`).toHaveCount(0);
        release();
        await expect(page.getByRole("heading", { level: 1, name: screen.heading, exact: true })).toBeVisible();
        await expect(page.locator("main[aria-busy='true']")).toHaveCount(0);
        feedback.push({ screen: screen.path, navigation, feedbackMs, contentMs: Math.round(performance.now() - started) });
      } finally {
        release();
      }
    }
  }
  await testInfo.attach("loading-feedback.json", { body: JSON.stringify({ project: testInfo.project.name, feedback }, null, 2), contentType: "application/json" });
});

test("Staff reads role options once when the add-person form opens and never for a list-only visit", async ({ page, completions }) => {
  await signIn(page, owner);
  const listOnly = await record(completions, async () => {
    await open(page, "/dashboard/staff", "Équipe");
  });
  expect(listOnly.filter(({ path }) => pathOnly(path) === "/staff-roles"), "a list-only visit reads no role options").toHaveLength(0);

  const dialog = page.getByRole("dialog", { name: "Ajouter une personne", exact: true });
  const opened = await record(completions, async () => {
    await page.getByRole("button", { name: "Ajouter une personne", exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Chargement des rôles personnalisés…")).toHaveCount(0);
    await dialog.getByLabel("E-mail", { exact: true }).focus();
    await dialog.getByLabel("Rôle personnalisé").focus();
  });
  expect(opened.filter(({ method, path }) => method === "GET" && pathOnly(path) === "/staff-roles"), "opening the dialog reads role options once").toHaveLength(1);
  await expect(dialog.getByText("Les rôles personnalisés sont indisponibles pour le moment.")).toHaveCount(0);

  const reopened = await record(completions, async () => {
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Ajouter une personne", exact: true }).click();
    await expect(dialog.getByText("Chargement des rôles personnalisés…")).toHaveCount(0);
  });
  expect(reopened.filter(({ path }) => pathOnly(path) === "/staff-roles"), "a second opening reuses the fresh role options").toHaveLength(0);
});

test("Caisse applies a shortcut at once, groups manual edits and keeps prior rows visible while a filter read is held", async ({ page, completions, holds }) => {
  await signIn(page, owner);
  await open(page, "/dashboard/payments?offset=25", "Caisse");
  const from = page.getByLabel("Encaissé du", { exact: true });
  await expect(from).toBeEnabled();
  await page.clock.install();
  const shortcut = await record(completions, async () => {
    await page.getByRole("button", { name: "Hier", exact: true }).click();
    await expect(from).toHaveValue(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
    const until = page.getByLabel("Au", { exact: true });
    const yesterday = await from.inputValue();
    await expect(until).toHaveValue(yesterday);
    await expect(page).toHaveURL(url => url.searchParams.get("receivedFrom") === yesterday && url.searchParams.get("receivedTo") === yesterday && !url.searchParams.has("offset"));
    await expect(page.getByRole("button", { name: "Hier", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText(`Période affichée : ${yesterday.split("-").reverse().join("/")}`)).toBeVisible();
  });
  expect(shortcut.filter(({ path }) => path.startsWith(CONTEXT)), "shortcut never re-reads context").toHaveLength(0);
  expect(shortcut.filter(({ method, path }) => method === "GET" && pathOnly(path) === "/payments/ledger-stream"), "shortcut takes one ledger read").toHaveLength(1);
  const repeated = await record(completions, async () => {
    await page.getByRole("button", { name: "Hier", exact: true }).click();
  });
  expect(repeated.filter(({ method, path }) => method === "GET" && pathOnly(path) === "/payments/ledger-stream"), "reselecting an applied shortcut takes no read").toHaveLength(0);

  const edits = await record(completions, async () => {
    const until = page.getByLabel("Au", { exact: true });
    await until.fill("");
    await page.getByRole("combobox", { name: "Statut", exact: true }).selectOption("reversed");
    await from.fill("2026-01-01");
    await from.fill("2026-01-02");
    await from.fill("2026-01-03");
    await expect(page).toHaveURL(url => url.searchParams.has("receivedFrom") && !url.searchParams.has("offset"));
    await expect(page.getByText("Les filtres ont changé. La liste affiche encore les filtres précédents.")).toBeVisible();
    await page.clock.runFor(300);
    await expect(page).toHaveURL(url => url.searchParams.has("receivedFrom") && !url.searchParams.has("reversal"));
    await page.getByRole("button", { name: "Appliquer les filtres" }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("receivedFrom") === "2026-01-03" && url.searchParams.get("reversal") === "reversed" && !url.searchParams.has("offset"));
  });
  expect(edits.filter(({ path }) => path.startsWith(CONTEXT)), "date edits never re-read context").toHaveLength(0);
  expect(edits.filter(({ method, path }) => method === "GET" && pathOnly(path) === "/payments/ledger-stream"), "three rapid date edits take one ledger read").toHaveLength(1);

  const release = hold(holds, "/payments/ledger-stream");
  try {
    await page.locator("#ledger-site").selectOption(site.id);
    await page.getByRole("button", { name: "Appliquer les filtres" }).click();
    await page.clock.runFor(150);
    await expect(page.getByRole("status").filter({ hasText: "Actualisation des paiements…" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Caisse", exact: true }), "prior content stays visible while the filter read is pending").toBeVisible();
  } finally {
    release();
  }
  await expect(page).toHaveURL(url => url.searchParams.get("siteId") === site.id && url.searchParams.get("receivedFrom") === "2026-01-03");
  await expect(page.getByRole("status").filter({ hasText: "Actualisation des paiements…" })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(url => url.pathname === "/dashboard");
  await page.goForward();
  await expect(page).toHaveURL(url => url.pathname === "/dashboard/payments" && url.searchParams.get("siteId") === site.id && url.searchParams.get("receivedFrom") === "2026-01-03");
  await expect(page.locator("#ledger-site")).toHaveValue(site.id);
  await expect(from).toHaveValue("2026-01-03");
  const combined = await record(completions, async () => {
    await page.getByRole("combobox", { name: "Statut", exact: true }).selectOption("active");
    await page.getByRole("button", { name: "Ce mois", exact: true }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("reversal") === "active" && url.searchParams.has("receivedFrom") && url.searchParams.has("receivedTo"));
  });
  expect(combined.filter(({ path }) => path.startsWith(CONTEXT)), "shortcut with pending edits never re-reads context").toHaveLength(0);
  expect(combined.filter(({ method, path }) => method === "GET" && pathOnly(path) === "/payments/ledger-stream"), "shortcut applies other pending edits in one read").toHaveLength(1);
});

test("six member filter and paging actions take six business reads and no context read", async ({ page, acceptance, completions }) => {
  for (let index = 0; index < 30; index += 1) {
    acceptance.harness.adminSql(`
      INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
      VALUES ('${randomUUID()}', '${owner.organizationId}', '${site.id}', 'Filter${index}', 'Paging', 'active');
    `);
  }
  await signIn(page, owner);
  await open(page, "/dashboard/members", "Membres");

  const search = page.getByLabel("Rechercher des membres", { exact: true });
  const status = page.getByLabel("Statut", { exact: true });
  const calls = await record(completions, async () => {
    for (const [action, query] of [
      [() => search.fill("Filter1"), "q=Filter1"],
      [() => search.fill("Filter2"), "q=Filter2"],
      [() => status.selectOption("inactive"), "status=inactive"],
      [() => status.selectOption("active"), "status=active"],
      [() => search.fill(""), null],
    ] as const) {
      await action();
      if (query) await expect(page).toHaveURL(new RegExp(query));
      else await expect(page).not.toHaveURL(/q=/);
      await settled(completions);
    }
    await page.getByRole("link", { name: "Page suivante", exact: true }).click();
    await expect(page).toHaveURL(/offset=25/);
  });

  expect(calls.filter(({ path }) => path.startsWith(CONTEXT)), "filters never re-read full context").toHaveLength(0);
  expect(calls.filter(({ method, path }) => method === "GET" && pathOnly(path) === "/members"), "one business read per action").toHaveLength(6);
});

test("an unavailable member read shows its outage with no secondary context read", async ({ page, completions, faults }) => {
  await signIn(page, owner);
  await open(page, "/dashboard/members", "Membres");
  const search = page.getByLabel("Rechercher des membres", { exact: true });
  try {
    const calls = await record(completions, async () => {
      faults.push({ path: "/members", status: 503 });
      await search.fill("Outage");
      await expect(page.getByRole("heading", { level: 1, name: "Membres indisponibles" })).toBeVisible();
    });
    expect(calls.filter(({ path }) => path.startsWith(CONTEXT)), "an outage never triggers a context read").toHaveLength(0);
    expect(calls.filter(({ method, path }) => method === "GET" && pathOnly(path) === "/members").map(({ status }) => status)).toEqual([503]);
  } finally {
    faults.length = 0;
  }
});

test("a member edit is one scoped PATCH with no pre-write read", async ({ page, acceptance, completions }) => {
  const { memberId } = seed(acceptance);
  await signIn(page, owner);
  await open(page, `/dashboard/members/${memberId}/edit`, "Modifier le membre");
  await page.getByLabel("Nom complet", { exact: true }).fill("Edited");

  const calls = await record(completions, async () => {
    await page.getByRole("button", { name: "Enregistrer le membre", exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === `/dashboard/members/${memberId}`);
    await expect(page.getByRole("heading", { level: 1, name: /Edited/ })).toBeVisible();
  });

  const submission = calls.slice(0, calls.findIndex(({ method }) => method === "PATCH") + 1);
  expect(submission.map(({ method, path }) => `${method} ${pathOnly(path)}`)).toEqual(["PATCH /members/:id"]);
  expect(calls.filter(({ method }) => method === "PATCH")).toHaveLength(1);
});

test("the member popup costs the page reads, one payment read on demand and nothing when it closes", async ({ page, acceptance, completions }) => {
  const { memberId, membershipId, stamp } = seed(acceptance);
  const periodId = randomUUID();
  const paymentId = randomUUID();
  acceptance.harness.adminSql(`
    INSERT INTO app.membership_periods (id, organization_id, site_id, customer_id, membership_id, starts_on, ends_on_exclusive, due_date, price_minor)
    SELECT '${periodId}', organization_id, site_id, customer_id, id, start_date, (start_date + interval '1 month')::date, start_date, 10000
    FROM app.memberships WHERE id = '${membershipId}';
    INSERT INTO app.payments (id, organization_id, membership_period_id, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id)
    VALUES ('${paymentId}', '${owner.organizationId}', '${periodId}', 10000, now(), '${owner.userId}', '${site.id}');
    INSERT INTO app.period_settlements (organization_id, membership_period_id, payment_id)
    VALUES ('${owner.organizationId}', '${periodId}', '${paymentId}');
  `);
  await signIn(page, owner);
  await open(page, `/dashboard/members?q=Budget${stamp}`, "Membres");
  const labels = (calls: Completion[]) => calls.map(({ method, path }) => `${method} ${pathOnly(path)}`).sort();
  const popup = page.getByRole("dialog", { name: "Fiche du membre", exact: true });

  const opening = await record(completions, async () => {
    await page.getByRole("link", { name: "Voir le membre", exact: true }).click();
    await expect(popup.getByRole("heading", { level: 1, name: `Budget${stamp} Member`, exact: true })).toBeVisible();
    await expect(popup.getByRole("link", { name: new RegExp(`^Voir l’abonnement : Budget ${stamp}`) })).toBeVisible();
    await expect(popup.getByRole("button", { name: "Voir les paiements", exact: true })).toBeVisible();
  });
  expect(labels(opening), "the popup makes the same reads as the page").toEqual(["GET /members/:id", "GET /membership-periods", "GET /memberships"]);
  expect(opening.filter(({ path }) => pathOnly(path) !== "/members/:id").every(({ path }) => path.includes(`memberId=${memberId}`))).toBe(true);

  const payments = await record(completions, async () => {
    await popup.getByRole("button", { name: "Voir les paiements", exact: true }).click();
    await expect.poll(() => completions.some(({ path }) => pathOnly(path) === "/payments")).toBe(true);
  });
  expect(labels(payments), "past payments take one read").toEqual(["GET /payments"]);
  const query = new URLSearchParams(payments[0]!.path.split("?")[1]);
  expect(query.get("memberId")).toBe(memberId);
  expect(query.get("limit")).toBe("25");

  const closing = await record(completions, async () => {
    await popup.getByRole("button", { name: "Fermer la fenêtre", exact: true }).click();
    await expect(popup).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1, name: "Membres", exact: true })).toBeVisible();
  });
  expect(labels(closing), "closing an unchanged profile reads nothing").toEqual([]);
});

test("several reminders read the gym texts once, add one read for the whole list, then read each shown member once", async ({ page, acceptance, completions }) => {
  const first = seed(acceptance);
  const second = seed(acceptance);
  acceptance.harness.adminSql(`
    UPDATE app.customers SET phone = '+212600000794' WHERE id IN ('${first.memberId}', '${second.memberId}');
    UPDATE app.memberships SET start_date = CURRENT_DATE - 40, end_date = CURRENT_DATE - 5 WHERE id IN ('${first.membershipId}', '${second.membershipId}');
  `);
  await signIn(page, owner);
  await open(page, `/dashboard/deadlines?view=expired`, "Échéances");
  const labels = (calls: Completion[]) => calls.map(({ method, path }) => `${method} ${pathOnly(path)}`).sort();
  const shown = ["GET /members/:id/last-reminder", "GET /membership-deadlines/:id/reminder-state"];
  const dialog = page.getByRole("dialog", { name: "Préparer les rappels" });
  const message = dialog.getByLabel("Message", { exact: true });

  const selecting = await record(completions, async () => {
    for (const { stamp } of [first, second]) {
      await page.getByRole("row").filter({ hasText: `Budget${stamp}` }).getByRole("checkbox").check();
    }
    await expect(page.getByRole("status").filter({ hasText: "2 membres sélectionnés" })).toBeVisible();
  });
  expect(labels(selecting), "selecting reads nothing").toEqual([]);

  const starting = await record(completions, async () => {
    await page.getByRole("button", { name: "Préparer les rappels (2)", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: / · 1 sur 2$/ })).toBeVisible();
    await expect(message).toBeVisible();
  });
  expect(labels(starting), "a selection starts with the first member and one read of the gym texts").toEqual([...shown, "GET /message-texts"].sort());

  const following = await record(completions, async () => {
    await dialog.getByRole("button", { name: "Suivant", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: / · 2 sur 2$/ })).toBeVisible();
    await expect(message).toBeVisible();
  });
  expect(labels(following)).toEqual(shown);

  const ending = await record(completions, async () => {
    await dialog.getByRole("button", { name: "Suivant", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Résumé", exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Fermer", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Effacer la sélection", exact: true }).click();
  });
  expect(labels(ending), "the summary and closing read nothing").toEqual([]);

  const whole = await record(completions, async () => {
    await page.getByRole("button", { name: "Préparer les rappels", exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(message).toBeVisible();
  });
  expect(labels(whole), "the whole list adds one read").toEqual([...shown, "GET /membership-deadlines/reminder-queue", "GET /message-texts"].sort());
});

test("a WhatsApp reminder reads the last one and the gym texts when it opens, makes one check per click and one write per confirmation", async ({ page, acceptance, completions }) => {
  const { memberId, membershipId, stamp } = seed(acceptance);
  acceptance.harness.adminSql(`
    UPDATE app.customers SET phone = '+212600000792' WHERE id = '${memberId}';
    UPDATE app.memberships SET start_date = CURRENT_DATE - 40, end_date = CURRENT_DATE - 5 WHERE id = '${membershipId}';
  `);
  await page.context().route("https://wa.me/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>WhatsApp</title>" }));
  await signIn(page, owner);
  await open(page, `/dashboard/deadlines?view=expired`, "Échéances");
  const row = page.getByRole("row").filter({ hasText: `Budget${stamp}` });
  const dialog = page.getByRole("dialog", { name: "Message WhatsApp" });
  const opening = await record(completions, async () => {
    await row.getByRole("button", { name: "Rappel WhatsApp", exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Message", { exact: true })).toBeVisible();
    await expect.poll(() => completions.some(({ path }) => pathOnly(path) === "/members/:id/last-reminder")).toBe(true);
  });
  expect(opening.map(({ method, path }) => `${method} ${pathOnly(path)}`).sort()).toEqual(["GET /members/:id/last-reminder", "GET /message-texts"]);
  const checking = await record(completions, async () => {
    const opened = page.context().waitForEvent("page");
    await dialog.getByRole("button", { name: "Ouvrir WhatsApp", exact: true }).click();
    const whatsapp = await opened;
    await whatsapp.waitForURL(/^https:\/\/wa\.me\/212600000792\?/);
    await whatsapp.close();
  });
  expect(checking.map(({ method, path }) => `${method} ${pathOnly(path)}`)).toEqual(["POST /membership-deadlines/:id/message-check"]);
  const confirming = await record(completions, async () => {
    await dialog.getByRole("button", { name: "Message envoyé", exact: true }).dblclick();
    await expect(dialog.getByRole("status").filter({ hasText: "Rappel enregistré." })).toBeVisible();
  });
  expect(confirming.map(({ method, path }) => `${method} ${pathOnly(path)}`)).toEqual(["POST /membership-deadlines/:id/reminders"]);
});

test("each staff save is authorized by its own write without a context read", async ({ page, acceptance, completions }) => {
  const { memberId, planId, membershipId, stamp } = seed(acceptance);
  await signIn(page, owner);
  const saves = [
    {
      path: "/dashboard/members/new", heading: "Ajouter un membre", submit: "Ajouter le membre", expected: ["POST /members"],
      saved: `Saved${stamp} Member`,
      fill: async () => {
        await page.getByLabel("Site", { exact: true }).selectOption(site.id);
        await page.getByLabel("Nom complet", { exact: true }).fill(`Saved${stamp} Member`);
      },
    },
    {
      path: "/dashboard/plans/new", heading: "Ajouter une formule", submit: "Ajouter la formule", expected: ["POST /membership-plans"],
      saved: "Formules", statusText: `Formule créée : Saved ${stamp}`,
      fill: async () => {
        await page.getByLabel("Nom de la formule", { exact: true }).fill(`Saved ${stamp}`);
        await page.getByLabel("Durée (mois)", { exact: true }).fill("1");
        await page.getByLabel("Prix", { exact: true }).fill("100");
      },
    },
    {
      path: `/dashboard/plans/${planId}/edit`, heading: "Modifier la formule", submit: "Enregistrer la formule", expected: ["PATCH /membership-plans/:id"],
      saved: `Edited ${stamp}`,
      fill: () => page.getByLabel("Nom de la formule", { exact: true }).fill(`Edited ${stamp}`),
    },
    {
      path: `/dashboard/memberships/${membershipId}/edit`, heading: "Modifier l’abonnement", submit: "Enregistrer l’abonnement",
      expected: ["GET /memberships/:id", "PATCH /memberships/:id"], saved: "Détails de l’abonnement",
      fill: () => page.getByLabel("Statut enregistré", { exact: true }).selectOption("suspended"),
    },
  ];
  for (const { path, heading, submit, expected, saved, statusText, fill } of saves) {
    await open(page, path, heading);
    await fill();
    const calls = await record(completions, async () => {
      await page.getByRole("button", { name: submit, exact: true }).click();
      await expect(page.getByRole("heading", { level: 1, name: saved, exact: true }), `${submit} opens the expected destination`).toBeVisible({ timeout: 30_000 });
      if (statusText) {
        await expect(page.getByRole("status").filter({ hasText: statusText }), `${submit} confirms the created record`).toHaveText(statusText);
      }
    });
    const write = calls.findIndex(({ method }) => method !== "GET");
    expect(calls.slice(0, write + 1).map(({ method, path: called }) => `${method} ${pathOnly(called)}`), `${submit} sends only its write`).toEqual(expected);
    expect(calls.filter(({ method }) => method !== "GET"), `${submit} writes once`).toHaveLength(1);
    expect(calls.filter(({ path: called }) => pathOnly(called) === CONTEXT), `${submit} reads no context`).toHaveLength(0);
  }
  expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE full_name = 'Saved${stamp} Member'`), "one member is created").toHaveLength(1);
  expect(acceptance.harness.queryRows(`SELECT id FROM app.membership_plans WHERE name = 'Saved ${stamp}'`), "one plan is created").toHaveLength(1);
  expect(acceptance.harness.queryRows(`SELECT status::text AS status FROM app.memberships WHERE id = '${membershipId}'`), "the membership is updated").toEqual([{ status: "suspended" }]);
  expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE id = '${memberId}'`)).toHaveLength(1);
});

type BareDashboardCase = {
  who: string;
  fixture: { userId: string; email: string };
  destination: string;
  heading: string | RegExp;
  calls: string[];
  arrange?: string;
  restore?: string;
  before?: () => Promise<void>;
  credentialGeneration?: number;
};

test("the bare dashboard address opens one gym with one call and sends everyone else where the context does", async ({ page, acceptance, completions, faults }, testInfo) => {
  const { manager, scopedStaff, multiOrganization, platformAdmin } = JOURNEY_FIXTURES;
  const overview = "GET /dashboard-overview";
  const context = `GET ${CONTEXT}`;
  const provisioning = randomUUID();
  const gate = (state: string, organizationId: string) => `INSERT INTO private.credential_gates
    (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, completed_at)
    SELECT '${scopedStaff.userId}', 1, '${state}', '${organizationId}', issued, issued + interval '72 hours', issued,
      CASE WHEN '${state}' = 'completed' THEN issued END
    FROM (SELECT now() - interval '5 minutes' AS issued) gate;`;
  const revoke = `UPDATE app.staff_memberships SET revoked_at = now() WHERE id = '${scopedStaff.staffMembershipId}';`;
  const reinstate = `UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = '${scopedStaff.staffMembershipId}';`;
  const setCredentialGeneration = async (userId: string, generation: number | null) => {
    const response = await fetch(`${LOCAL_AUTH_URL}/auth/v1/admin/users/${userId}`, {
      method: "PUT",
      headers: { apikey: LOCAL_ADMIN_KEY, authorization: `Bearer ${LOCAL_ADMIN_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ app_metadata: { gymtrack_credential_generation: generation } }),
    });
    expect(response.ok, "the local provider stores the credential generation").toBe(true);
  };
  const cases: BareDashboardCase[] = [
    { who: "owner", fixture: owner, destination: "/dashboard", heading: owner.organizationName, calls: [overview] },
    { who: "manager", fixture: manager, destination: "/dashboard", heading: manager.organizationName, calls: [overview] },
    { who: "custom role", fixture: scopedStaff, destination: "/dashboard", heading: scopedStaff.organizationName, calls: [overview] },
    { who: "several gyms", fixture: multiOrganization, destination: "/select-organization", heading: /./, calls: [overview, context] },
    { who: "platform admin without a gym", fixture: platformAdmin, destination: "/no-access", heading: /./, calls: [overview, context] },
    {
      who: "platform admin with a gym", fixture: manager, destination: "/dashboard", heading: manager.organizationName, calls: [overview, context, overview, "GET /announcements/count"],
      arrange: `INSERT INTO private.platform_admins(auth_user_id) VALUES ('${manager.userId}');`,
      restore: `DELETE FROM private.platform_admins WHERE auth_user_id = '${manager.userId}';`,
    },
    { who: "no gym", fixture: scopedStaff, destination: "/no-access", heading: /./, calls: [overview, context], arrange: revoke, restore: reinstate },
    {
      who: "owner without a first site", fixture: scopedStaff, destination: "/onboarding/first-site", heading: /./, calls: [overview, context],
      credentialGeneration: 1,
      arrange: `${revoke}
        INSERT INTO app.organizations(id, name, slug, status) VALUES ('${provisioning}', 'Bare setup', 'bare-${provisioning}', 'provisioning');
        INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role) VALUES ('${provisioning}', '${provisioning}', '${scopedStaff.userId}', 'owner');
        ${gate("completed", provisioning)}`,
      restore: `DELETE FROM private.credential_gates WHERE auth_user_id = '${scopedStaff.userId}';
        DELETE FROM app.staff_memberships WHERE organization_id = '${provisioning}';
        DELETE FROM app.organizations WHERE id = '${provisioning}';
        ${reinstate}`,
    },
    {
      who: "required password change", fixture: scopedStaff, destination: "/start", heading: /./, calls: [overview, context],
      arrange: gate("change_required", owner.organizationId),
      restore: `DELETE FROM private.credential_gates WHERE auth_user_id = '${scopedStaff.userId}';`,
    },
    {
      who: "expired session", fixture: owner, destination: "/login", heading: "Se connecter", calls: [],
      before: async () => {
        acceptance.auth.revokeSessions(owner);
        await page.context().clearCookies();
      },
    },
    {
      who: "API outage", fixture: owner, destination: "/dashboard", heading: "Tableau de bord temporairement indisponible", calls: [overview],
      before: async () => {
        for (const path of ["/dashboard-overview", CONTEXT, CONTEXT, CONTEXT]) faults.push({ path, status: 503 });
      },
    },
  ];
  const measured: { who: string; calls: string[]; visited: string[] }[] = [];
  for (const { who, fixture, destination, heading, calls: expected, arrange, restore, before, credentialGeneration } of cases) {
    await test.step(who, async () => {
      await page.context().clearCookies();
      const visited: string[] = [];
      let bareDocuments = 0;
      const onNavigated = (frame: Frame) => {
        const pathname = new URL(frame.url()).pathname;
        if (frame === page.mainFrame() && visited.at(-1) !== pathname) visited.push(pathname);
      };
      const onRequest = (request: Request) => {
        if (request.isNavigationRequest() && new URL(request.url()).pathname === "/dashboard") bareDocuments += 1;
      };
      try {
        if (credentialGeneration) await setCredentialGeneration(fixture.userId, credentialGeneration);
        await signIn(page, fixture);
        await settled(completions);
        if (arrange) acceptance.harness.adminSql(arrange);
        await before?.();
        page.on("framenavigated", onNavigated);
        page.on("request", onRequest);
        const calls = await record(completions, async () => {
          await page.goto(`${LOCAL_WEB_URL}/dashboard`);
          await expect(page).toHaveURL((url) => url.pathname === destination);
          await expect(page.getByRole("heading", { level: 1, name: heading }).first()).toBeVisible({ timeout: 30_000 });
        });
        const names = calls.map(({ method, path }) => `${method} ${pathOnly(path)}`);
        measured.push({ who, calls: names, visited });
        expect.soft(names.slice(0, 2), `${who} opens the bare address with its first calls`).toEqual(expected.slice(0, 2));
        if (destination === "/dashboard") expect.soft([...names].sort(), `${who} makes no further call`).toEqual([...expected].sort());
        expect.soft(visited.at(-1), `${who} ends at one destination`).toBe(destination);
        expect.soft(new Set(visited).size, `${who} never returns to a page it left`).toBe(visited.length);
        expect.soft(bareDocuments, `${who} loads the bare address once`).toBe(1);
      } finally {
        page.off("framenavigated", onNavigated);
        page.off("request", onRequest);
        faults.length = 0;
        if (restore) acceptance.harness.adminSql(restore);
        if (credentialGeneration) await setCredentialGeneration(fixture.userId, null);
      }
    });
  }
  await testInfo.attach("bare-dashboard-calls.json", { body: JSON.stringify(measured, null, 2), contentType: "application/json" });
});

test("direct login lands on its workspace without a dashboard → start bounce", async ({ page, completions, events }) => {
  for (const [fixture, destination] of [
    [JOURNEY_FIXTURES.multiOrganization, "/select-organization"],
    [owner, "/dashboard"],
  ] as const) {
    await page.context().clearCookies();
    const visited: string[] = [];
    const documents: string[] = [];
    const onNavigated = (frame: Frame) => {
      if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname);
    };
    const onRequest = (request: Request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(new URL(request.url()).pathname);
    };
    page.on("framenavigated", onNavigated);
    page.on("request", onRequest);
    await settled(completions);
    const started = events.length;
    const calls = await record(completions, async () => {
      await page.goto(`${LOCAL_WEB_URL}/login`);
      await page.getByLabel("E-mail", { exact: true }).fill(fixture.email);
      await page.getByLabel("Mot de passe", { exact: true }).fill(FIXTURE_PASSWORD);
      await page.getByRole("button", { name: "Se connecter", exact: true }).click();
      await expect(page).toHaveURL((url) => url.pathname === destination && url.searchParams.get("entry") !== "login");
      if (fixture === owner) {
        await expect(page).toHaveURL((url) => url.searchParams.get("organization") === owner.organizationId);
        await expect(page.locator(WIDGETS), "the owner waits for every final overview section").toHaveCount(3, { timeout: 30_000 });
      }
    });
    page.off("framenavigated", onNavigated);
    page.off("request", onRequest);
    const starts = events.slice(started).filter(({ phase }) => phase === "start").map(({ path }) => pathOnly(path));
    expect(visited, `${fixture.email} never passes through /start`).not.toContain("/start");
    if (fixture === owner) {
      expect(starts.filter(path => path === CONTEXT), "the owner starts no context read").toHaveLength(0);
      expect(calls.filter(({ path }) => path.startsWith(CONTEXT)), "the owner completes no context read").toHaveLength(0);
      expect(starts.filter(path => path === "/dashboard-overview"), "the owner starts one overview").toHaveLength(1);
      expect(calls.filter(({ path }) => pathOnly(path) === "/dashboard-overview"), "the owner completes one overview").toHaveLength(1);
      expect(starts.filter(path => path === "/announcements/count"), "the streamed workspace seeds the bell").toHaveLength(0);
      expect(documents.filter(path => path === "/dashboard"), "URL canonicalization adds no second dashboard navigation").toHaveLength(1);
      await page.reload();
      await expect(page).toHaveURL((url) => url.pathname === "/dashboard" && url.searchParams.get("organization") === owner.organizationId);
      await expect(page.getByRole("heading", { level: 1, name: owner.organizationName! })).toBeVisible();
    } else {
      expect(calls.filter(({ path }) => path.startsWith(CONTEXT)).length, `${fixture.email} context reads`).toBeLessThanOrEqual(1);
    }
  }
});

const WIDGETS = "#cash-overview-heading, #expiring-deadlines-heading, #expired-deadlines-heading";

function organizationMissing(page: Page): number {
  return new URL(page.url()).searchParams.get("organization") === owner.organizationId ? 0 : 1;
}

function setVisibility(page: Page, value: "visible" | "hidden"): Promise<void> {
  return page.evaluate(state => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);
}

async function fillCredentials(page: Page, password: string): Promise<void> {
  await page.getByLabel("E-mail", { exact: true }).fill(owner.email);
  await page.getByLabel("Mot de passe", { exact: true }).fill(password);
}

budgetTest("password login stays inside its staged request budget and a duplicated context read is caught", async ({ page, acceptance, budget: { recorder, report } }) => {
  await page.goto(`${LOCAL_WEB_URL}/login`);
  await fillCredentials(page, "incorrect-fixture-password");
  await recorder.settle();
  const failure = recorder.mark();
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
  await expect(page.locator("#login-error"), "a rejected password reports the sign-in failure").toBeVisible();
  await recorder.settle();
  await expect(page).toHaveURL(url => url.pathname === "/login");
  report.record("login.failure", failure);

  await fillCredentials(page, FIXTURE_PASSWORD);
  await recorder.settle();
  const login = recorder.mark();
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: owner.organizationName! })).toBeVisible({ timeout: 30_000 });
  const clickToShell = recorder.elapsed(login);
  const authToShell = recorder.sinceFirst(login, "auth", "POST /auth/v1/token?grant_type=password");
  await expect(page.locator(WIDGETS), "the owner sees every overview widget").toHaveCount(3, { timeout: 30_000 });
  const clickToWidgets = recorder.elapsed(login);
  await recorder.settleLogin();
  const loginMetrics = { "url.organizationMissing": organizationMissing(page) };
  report.record("login.owner", login, {
    ...loginMetrics,
    "ms.clickToShell": clickToShell,
    "ms.clickToWidgets": clickToWidgets,
    ...(authToShell === undefined ? {} : { "ms.authToShell": authToShell }),
  });

  await budgetTest.step("a deliberately duplicated context read breaks the login budget", async () => {
    const before = recorder.metrics(login, loginMetrics)["api GET /v1/me/context"] ?? 0;
    const status = await page.evaluate(async ({ url, token }) => {
      const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
      await response.arrayBuffer();
      return response.status;
    }, { url: `${LOCAL_API_URL}${CONTEXT}`, token: acceptance.auth.tokenFor(owner) });
    expect(status, "the deliberate duplicate context read is authorized").toBe(200);
    await recorder.settle();
    const duplicated = recorder.metrics(login, loginMetrics);
    expect(duplicated["api GET /v1/me/context"], "the recorder counts the real duplicate context read").toBe(before + 1);
    for (const stage of [undefined, "target"] as const) {
      expect(
        budgetViolations(evaluateBudgets(duplicated, REQUEST_BUDGETS["login.owner"], stage)),
        `the ${stage ?? "active"} login ceiling matches the measured context reads, so one extra read is rejected`,
      ).toContainEqual(expect.stringMatching(/^api GET \/v1\/me\/context: /));
    }
  });
  report.assertWithinBudgets();
});

budgetTest("an idle visible tab, a short return and a long return stay inside their staged request budgets", async ({ page, budget: { recorder, report } }) => {
  await page.clock.install();
  await signIn(page, owner);
  await expect(page.locator(WIDGETS)).toHaveCount(3);
  await recorder.settleLogin();

  const idle = recorder.mark();
  for (let minute = 0; minute < 5; minute += 1) {
    await page.clock.runFor(60_000);
    await recorder.settle();
  }
  report.record("idle.visible", idle);

  const shortReturn = recorder.mark();
  await setVisibility(page, "hidden");
  await page.clock.runFor(20_000);
  await setVisibility(page, "visible");
  await recorder.settle();
  await expect(page.getByRole("heading", { level: 1, name: owner.organizationName! })).toBeVisible();
  report.record("return.short", shortReturn);

  const longReturn = recorder.mark();
  await setVisibility(page, "hidden");
  await page.clock.runFor(5 * 60_000);
  await setVisibility(page, "visible");
  await recorder.settle();
  await expect(page.getByRole("heading", { level: 1, name: owner.organizationName! })).toBeVisible();
  await expect(page.locator(WIDGETS), "the returned dashboard shows every overview widget").toHaveCount(3);
  await recorder.settle();
  report.record("return.long", longReturn, { "url.organizationMissing": organizationMissing(page) });
  report.assertWithinBudgets();
});

budgetTest("sidebar dashboard entry, two registrations and logout stay inside their staged request budgets", async ({ page, acceptance, budget: { recorder, report } }) => {
  const stamp = randomUUID().slice(0, 8);
  const planId = randomUUID();
  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans (id, organization_id, name, duration_months, price, currency, is_active)
    VALUES ('${planId}', '${owner.organizationId}', 'Budget ${stamp}', 1, 100, 'MAD', true);
  `);
  await signIn(page, owner);
  await open(page, "/dashboard/members", "Membres");
  await recorder.settle();

  const sidebar = recorder.mark();
  await followNavigation(page, "Tableau de bord");
  await expect(page.getByRole("heading", { level: 1, name: owner.organizationName! })).toBeVisible();
  await expect(page.locator(WIDGETS)).toHaveCount(3);
  const clickToWidgets = recorder.elapsed(sidebar);
  await recorder.settle();
  report.record("entry.sidebar", sidebar, { "url.organizationMissing": organizationMissing(page), "ms.clickToWidgets": clickToWidgets });

  const registration = recorder.mark();
  await open(page, "/dashboard/members/register", "Nouveau membre et encaissement");
  for (const lastName of ["First", "Second"]) {
    if (lastName === "Second") await page.getByRole("button", { name: "Inscrire un autre membre" }).click();
    await page.getByLabel("Site", { exact: true }).selectOption(site.id);
    await page.getByLabel("Formule", { exact: true }).selectOption(planId);
    await page.getByLabel("Nom complet", { exact: true }).fill(`Budget${stamp} ${lastName}`);
    await choosePayment(page, "Encaisser");
    await page.getByRole("button", { name: "Encaisser · 100,00 MAD", exact: true }).click();
    await expect(page.getByRole("link", { name: "Voir le membre" }), `${lastName} registration is confirmed`).toBeVisible();
    await recorder.settle();
  }
  await page.getByRole("button", { name: "Fermer", exact: true }).click();
  await expect(page.getByRole("button", { name: "Voir le reçu" })).toBeVisible();
  await recorder.settle();
  report.record("registration.twice", registration);
  expect(acceptance.harness.queryRows(`SELECT id FROM app.customers
    WHERE organization_id = '${owner.organizationId}' AND full_name LIKE 'Budget${stamp} %'`), "each registration creates one distinct member").toHaveLength(2);

  const logout = recorder.mark();
  await signOut(page);
  await expect(page).toHaveURL(url => url.pathname === "/");
  await recorder.settle();
  report.record("logout", logout);
  report.assertWithinBudgets();
});

budgetTest("a closure journey previews pages, extends in bounded pages, opens WhatsApp and undoes inside its request budget", async ({ page, acceptance, budget: { recorder, report } }) => {
  const stamp = randomUUID().slice(0, 8);
  const closureSite = randomUUID();
  const planId = randomUUID();
  const closureSiteName = `Fermeture ${stamp}`;
  acceptance.harness.adminSql(`
    INSERT INTO app.sites(id, organization_id, name, timezone)
    VALUES ('${closureSite}', '${owner.organizationId}', '${closureSiteName}', 'Africa/Casablanca');
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
    VALUES ('${planId}', '${owner.organizationId}', 'Closure ${stamp}', 1, 100);
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status)
    SELECT gen_random_uuid(), '${owner.organizationId}', '${closureSite}', 'Closure${stamp}',
      lpad(g::text, 2, '0'), '+2126' || lpad((10000000 + g)::text, 8, '0'), 'active'
    FROM generate_series(1, 27) AS g;
    INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
    SELECT gen_random_uuid(), '${owner.organizationId}', c.site_id, c.id, '${planId}',
      '2026-02-01', '2026-04-30', 'active'
    FROM app.customers c
    WHERE c.organization_id = '${owner.organizationId}' AND c.site_id = '${closureSite}';
    INSERT INTO app.membership_periods(
      id, organization_id, site_id, customer_id, membership_id,
      starts_on, ends_on_exclusive, due_date, price_minor, status
    )
    SELECT gen_random_uuid(), m.organization_id, m.site_id, m.customer_id, m.id,
      ('2026-02-01'::date + make_interval(months => p.month))::date,
      ('2026-02-01'::date + make_interval(months => p.month + 1))::date,
      ('2026-02-01'::date + make_interval(months => p.month))::date,
      10000, 'expected'
    FROM app.memberships m
    CROSS JOIN generate_series(0, 2) AS p(month)
    WHERE m.organization_id = '${owner.organizationId}' AND m.site_id = '${closureSite}';
  `);
  await page.context().route("https://wa.me/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>WhatsApp</title>" }));
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await recorder.settle();

  const journey = recorder.mark();
  await open(page, "/dashboard/closures", "Fermetures");
  await page.getByLabel("Site", { exact: true }).selectOption(closureSite);
  await page.getByLabel("Motif", { exact: true }).fill("Travaux");
  await page.getByLabel("Du", { exact: true }).fill("2026-02-10");
  await page.getByLabel("Au", { exact: true }).fill("2026-02-14");
  await page.getByRole("button", { name: "Afficher l’aperçu", exact: true }).click();
  await expect(page.getByText("Abonnements 1 à 25 sur 27", { exact: true })).toBeVisible();
  await expect(page.getByText("27 abonnements concernés", { exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), "the closure form fits 390 px").toBeLessThanOrEqual(390);
  await recorder.settle();

  await page.getByRole("button", { name: "Suivants", exact: true }).press("Enter");
  await expect(page.getByText("Abonnements 26 à 27 sur 27", { exact: true })).toBeVisible();
  await recorder.settle();

  await page.getByRole("button", { name: "Créer la fermeture", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Fermeture enregistrée." })).toBeVisible();
  await expect(page.getByText("Abonnements 1 à 25 sur 27", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Étendre 25 abonnements", exact: true })).toBeVisible();
  await expect(page.getByText("L’extension porte sur les 25 abonnements affichés sur cette page.", { exact: true })).toBeVisible();
  await recorder.settle();

  await page.getByRole("button", { name: "Étendre 25 abonnements", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "25 abonnements étendus." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Étendre 25 abonnements", exact: true })).toHaveCount(0);
  await recorder.settle();

  await page.getByRole("button", { name: "Suivants", exact: true }).click();
  await expect(page.getByText("Abonnements 26 à 27 sur 27", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Étendre 2 abonnements", exact: true })).toBeVisible();
  await recorder.settle();

  await page.getByRole("button", { name: "Étendre 2 abonnements", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "2 abonnements étendus." })).toBeVisible();
  await expect(page.getByText("Abonnements 1 à 25 sur 27", { exact: true })).toBeVisible();
  await expect(page.getByText("27 étendus · 27 abonnements concernés", { exact: true }).first()).toBeVisible();
  await recorder.settle();

  const dialog = page.getByRole("dialog", { name: "Message WhatsApp" });
  await page.getByRole("button", { name: /^Envoyer un message WhatsApp à / }).first().click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Message", { exact: true })).toHaveValue(/prolongé jusqu’au 05\/05\/2026/);
  await recorder.settle();
  const opened = page.context().waitForEvent("page");
  await dialog.getByRole("button", { name: "Ouvrir WhatsApp", exact: true }).click();
  const whatsapp = await opened;
  await whatsapp.waitForURL(/^https:\/\/wa\.me\/212610000001\?/);
  await whatsapp.close();
  await expect(dialog.getByRole("status").filter({ hasText: "WhatsApp est ouvert dans une autre fenêtre." })).toBeVisible();
  await recorder.settle();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "Annuler l’extension", exact: true }).click();
  await expect(page.getByRole("group", { name: "Confirmer l’annulation de l’extension" })).toBeVisible();
  await page.getByRole("button", { name: "Confirmer l’annulation", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "27 abonnements restaurés." })).toBeVisible();
  await expect(page.getByText("0 étendu · 27 annulés · 27 abonnements concernés", { exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth), "the extended detail fits 390 px").toBeLessThanOrEqual(390);
  await recorder.settle();
  report.record("closure.journey", journey);
  report.assertWithinBudgets();

  const rows = acceptance.harness.queryRows(`
    SELECT m.end_date::text AS end_date,
      (SELECT count(*)::int FROM app.site_closure_extensions e
        WHERE e.membership_id = m.id AND e.status = 'undone')::int AS undone
    FROM app.memberships m
    WHERE m.organization_id = '${owner.organizationId}' AND m.site_id = '${closureSite}'
  `);
  expect(rows, "the undo restores every membership once").toHaveLength(27);
  expect(rows.every(row => row.end_date === "2026-04-30" && row.undone === 1)).toBe(true);
  const closureRows = acceptance.harness.queryRows(`
    SELECT id::text AS id FROM app.site_closures
    WHERE organization_id = '${owner.organizationId}' AND site_id = '${closureSite}'
  `);
  expect(closureRows, "one closure is recorded at the fresh site").toHaveLength(1);
  const closureId = String(closureRows[0]!.id);
  const history = acceptance.harness.queryRows(`
    SELECT event_type::text AS event_type, count(*)::int AS count
    FROM private.audit_events
    WHERE organization_id = '${owner.organizationId}' AND resource_type = 'membership'
      AND metadata->>'closureId' = '${closureId}'
    GROUP BY event_type ORDER BY event_type
  `);
  expect(history, "every extension and every undo is written to history").toEqual([
    { event_type: "closure.membership_extended", count: 27 },
    { event_type: "closure.membership_undo", count: 27 },
  ]);
});

async function hiddenFor(page: Page, ms: number): Promise<{ stale: string | null; contentShown: boolean }> {
  await setVisibility(page, "hidden");
  await page.clock.fastForward(ms);
  return page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    const content = document.querySelector("[data-gymtrack-protected-content]");
    return {
      stale: document.documentElement.getAttribute("data-gymtrack-session-stale"),
      contentShown: content instanceof HTMLElement && content.checkVisibility(),
    };
  });
}

function apiStarts(events: ApiEvent[], from: number): string[] {
  return events.slice(from).filter(({ phase }) => phase === "start").map(({ path }) => pathOnly(path));
}

test("an unchanged tab return resumes below 60 seconds and rechecks access once from 60 seconds without a reload", async ({ page, completions, events }) => {
  await page.clock.install();
  await signIn(page, owner);
  await page.goto(scoped("/dashboard/members"));
  const heading = page.getByRole("heading", { level: 1, name: "Membres" });
  await expect(heading).toBeVisible();
  let documents = 0;
  const onNavigated = (frame: Frame) => {
    if (frame === page.mainFrame()) documents++;
  };
  page.on("framenavigated", onNavigated);
  try {
    for (const [hiddenMs, checks] of [[5_000, 0], [55_000, 0], [60_000, 1], [61_000, 1], [5 * 60_000, 1]] as const) {
      await settled(completions);
      const from = events.length;
      const returned = await hiddenFor(page, hiddenMs);
      if (checks) expect(returned, `${hiddenMs} ms masks before the check`).toEqual({ stale: "true", contentShown: false });
      else expect(returned, `${hiddenMs} ms keeps the page`).toEqual({ stale: null, contentShown: true });
      await expect(heading).toBeVisible();
      await expect(page.locator("html")).not.toHaveAttribute("data-gymtrack-session-stale", "true");
      await settled(completions);
      const starts = apiStarts(events, from);
      expect(starts.filter(path => path === "/access-check"), `${hiddenMs} ms access checks`).toHaveLength(checks);
      for (const path of [CONTEXT, "/members", "/dashboard-overview", "/payments/summary"]) {
        expect(starts.filter(started => started === path), `${hiddenMs} ms never repeats ${path}`).toHaveLength(0);
      }
      expect(starts.filter(path => path === "/announcements/count").length, `${hiddenMs} ms reads the count only when its schedule is due`).toBeLessThanOrEqual(1);
      if (hiddenMs === 5_000) expect(starts, "a brief return without due work makes no request").toEqual([]);
    }
  } finally {
    page.off("framenavigated", onNavigated);
  }
  expect(documents, "no return recreates the document").toBe(0);
});

test("an offline long return stays masked and checks access once when the connection returns", async ({ page, completions, events }) => {
  await page.clock.install();
  await signIn(page, owner);
  await page.goto(scoped("/dashboard/members"));
  const heading = page.getByRole("heading", { level: 1, name: "Membres" });
  await expect(heading).toBeVisible();
  await settled(completions);
  const from = events.length;
  await page.evaluate(() => Object.defineProperty(navigator, "onLine", { configurable: true, value: false }));
  expect(await hiddenFor(page, 61_000)).toEqual({ stale: "true", contentShown: false });
  await expect(page.getByRole("status").filter({ hasText: "Vous êtes hors connexion." })).toContainText("Votre page revient dès que la connexion est rétablie.");
  await expect(page.getByRole("button", { name: "Réessayer", exact: true })).toBeVisible();
  await expect(heading).toBeHidden();
  await settled(completions);
  expect(apiStarts(events, from).filter(path => path === "/access-check"), "an offline return never reveals or checks").toHaveLength(0);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
  });
  await expect(heading).toBeVisible();
  await settled(completions);
  expect(apiStarts(events, from).filter(path => path === "/access-check"), "repeated online events coalesce into one check").toHaveLength(1);
});

test("a slow access check explains the wait and gives back the open dialog, typed text and focus", async ({ page, completions, events, holds }) => {
  await page.clock.install();
  await signIn(page, owner);
  await page.goto(scoped("/dashboard/members"));
  await page.getByRole("button", { name: "Ajouter un membre" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Ajouter un membre" });
  const fullName = dialog.getByLabel("Nom complet", { exact: true });
  await fullName.fill("Typed before the switch");
  await expect(fullName).toBeFocused();
  await settled(completions);
  const from = events.length;
  const checking = page.getByRole("status").filter({ hasText: "Vérification de votre accès…" });
  const retry = page.getByRole("button", { name: "Réessayer", exact: true });
  const release = hold(holds, "/access-check");
  try {
    expect(await hiddenFor(page, 61_000)).toEqual({ stale: "true", contentShown: false });
    await expect(dialog).toBeHidden();
    await expect(checking).toContainText("Votre page revient dans un instant.");
    await expect(retry).toHaveCount(0);
    await page.clock.fastForward(8_000);
    await expect(checking).toContainText("Cela prend plus de temps que d’habitude.");
    await page.keyboard.press("Escape");
    await retry.click();
    await expect(checking).toContainText("Votre page revient dans un instant.");
    await expect(dialog).toBeHidden();
  } finally {
    release();
  }
  await expect(dialog).toBeVisible();
  await expect(checking).toHaveCount(0);
  await expect(fullName).toHaveValue("Typed before the switch");
  await expect(fullName).toBeFocused();
  await settled(completions);
  expect(apiStarts(events, from).filter(path => path === "/access-check"), "a retry during a check that succeeds adds no request").toHaveLength(1);
});

test("a failed access check keeps the page hidden until a retry gives back the same position", async ({ page, completions, events, faults }) => {
  await page.clock.install();
  await signIn(page, owner);
  await page.goto(scoped("/dashboard/members"));
  const heading = page.getByRole("heading", { level: 1, name: "Membres" });
  await expect(heading).toBeVisible();
  await settled(completions);
  await page.setViewportSize({ width: 390, height: 420 });
  const scrollTop = () => page.evaluate(() => Math.round(window.scrollY));
  await page.evaluate(() => window.scrollTo({ top: 120, behavior: "instant" }));
  await expect.poll(scrollTop).toBe(120);
  const from = events.length;
  faults.push({ path: "/access-check", status: 503 });
  expect(await hiddenFor(page, 61_000)).toEqual({ stale: "true", contentShown: false });
  await expect(page.getByRole("status").filter({ hasText: "Vérification de votre accès…" })).toContainText("Cela prend plus de temps que d’habitude.");
  await expect(heading).toBeHidden();
  await page.getByRole("button", { name: "Réessayer", exact: true }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-gymtrack-session-stale", "true");
  await expect.poll(scrollTop).toBe(120);
  await settled(completions);
  expect(apiStarts(events, from).filter(path => path === "/access-check"), "the failed check and the retry are the only two").toHaveLength(2);
});

function announcementVisibility(page: Page, value: "visible" | "hidden"): Promise<void> {
  return page.evaluate(state => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);
}

function countStarts(events: ApiEvent[], from: number): number {
  return events.slice(from).filter(({ phase, path }) => phase === "start" && pathOnly(path) === "/announcements/count").length;
}

test("important announcements refresh only in the visible tab and return on resume", async ({ page, acceptance, completions, events }) => {
  await page.clock.install();
  const title = "Important " + randomUUID();
  await settled(completions);
  const start = completions.length;
  const startedFrom = events.length;
  const reads = () => completions.slice(start).filter(({ path }) => pathOnly(path) === "/announcements/count").length;
  const starts = () => countStarts(events, startedFrom);
  const banner = page.getByRole("region", { name: "Annonce importante" });
  try {
    acceptance.harness.adminSql(`INSERT INTO app.announcements(organization_id, created_by, title, body, priority)
      VALUES ('${owner.organizationId}', '${owner.staffMembershipId}', '${title}', 'Texte complet', 'normal')`);
    await signIn(page, owner);
    await expect(page.getByRole("button", { name: "Notifications (1)", exact: true })).toBeVisible();
    await expect(banner).toHaveCount(0);
    await settled(completions);
    expect(starts(), "the first workspace record seeds the badge without a count").toBe(0);
    acceptance.harness.adminSql(`UPDATE app.announcements SET priority = 'important'
      WHERE organization_id = '${owner.organizationId}' AND title = '${title}'`);
    await page.clock.fastForward(301000);
    await expect(banner).toContainText(title);
    await banner.getByText("Voir l’annonce").click();
    await expect(banner.getByText("Texte complet")).toBeVisible();
    await settled(completions);
    expect(starts(), "the seeded schedule refreshes once after its interval").toBe(1);
    expect(reads()).toBe(1);
    let documents = 0;
    const onNavigated = (frame: Frame) => {
      if (frame === page.mainFrame()) documents++;
    };
    page.on("framenavigated", onNavigated);
    await announcementVisibility(page, "hidden");
    await page.clock.fastForward(305000);
    await settled(completions);
    expect(starts(), "a hidden tab starts no count").toBe(1);
    acceptance.harness.adminSql(`UPDATE app.announcements SET withdrawn_at = now()
      WHERE organization_id = '${owner.organizationId}' AND title = '${title}'`);
    const checkedFrom = events.length;
    await announcementVisibility(page, "visible");
    await expect(banner).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    await settled(completions);
    page.off("framenavigated", onNavigated);
    expect(events.slice(checkedFrom).filter(({ phase, path }) => phase === "start" && pathOnly(path) === "/access-check"), "one access check precedes the resume").toHaveLength(1);
    expect(starts(), "the resumed bell refreshes its overdue summary once").toBe(2);
    expect(documents, "the long return keeps the document").toBe(0);
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.announcements WHERE organization_id = '${owner.organizationId}' AND title = '${title}'`);
  }
});

test("an important announcement that lapses in a hidden tab stays hidden until one fresh count confirms it", async ({ page, acceptance, completions, events, holds }) => {
  await page.clock.install();
  const title = "Expiring " + randomUUID();
  const banner = page.getByRole("region", { name: "Annonce importante" });
  try {
    acceptance.harness.adminSql(`INSERT INTO app.announcements(organization_id, created_by, title, body, priority, expires_at)
      VALUES ('${owner.organizationId}', '${owner.staffMembershipId}', '${title}', 'Texte expirant', 'important', now() + interval '45 seconds')`);
    await settled(completions);
    const startedFrom = events.length;
    await signIn(page, owner);
    await expect(banner).toContainText(title);
    await settled(completions);
    expect(countStarts(events, startedFrom), "the seed carries the important announcement").toBe(0);

    await announcementVisibility(page, "hidden");
    acceptance.harness.adminSql(`UPDATE app.announcements SET expires_at = now()
      WHERE organization_id = '${owner.organizationId}' AND title = '${title}'`);
    await page.clock.fastForward(50000);
    await settled(completions);
    expect(countStarts(events, startedFrom), "the lapsed deadline starts nothing while hidden").toBe(0);

    const release = hold(holds, "/announcements/count");
    try {
      await announcementVisibility(page, "visible");
      await expect.poll(() => countStarts(events, startedFrom)).toBe(1);
      await expect(banner, "a lapsed message is never shown while its refresh is pending").toHaveCount(0);
    } finally {
      release();
    }
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    await expect(banner).toHaveCount(0);
    await settled(completions);
    expect(countStarts(events, startedFrom), "the resumed tab refreshes exactly once").toBe(1);
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.announcements WHERE organization_id = '${owner.organizationId}' AND title = '${title}'`);
  }
});

test("notification bell reads active announcements once per opening", async ({ page, acceptance, completions }) => {
  const start = completions.length;
  const org = owner.organizationId;
  const stamp = randomUUID();
  acceptance.harness.adminSql(`
    INSERT INTO app.announcements(organization_id, created_by, title, body, published_at)
    SELECT organization_id, id, entries.title, 'Information ' || entries.title, entries.published
    FROM app.staff_memberships CROSS JOIN (VALUES
      ('First ${stamp}', now() - interval '1 minute'), ('Second ${stamp}', now())
    ) AS entries(title, published)
    WHERE organization_id = '${org}' AND auth_user_id = '${owner.userId}';
  `);
  try {
    await signIn(page, owner);
    const bell = page.getByRole("button", { name: "Notifications (2)", exact: true });
    await expect(bell).toBeVisible();
    await settled(completions);
    expect(completions.slice(start).filter(({ path }) => pathOnly(path) === "/announcements"), "the badge loads without the full feed").toHaveLength(0);
    await bell.click();
    const panel = page.getByRole("dialog", { name: "Notifications" });
    const titles = panel.locator("summary");
    await expect(titles.first()).toContainText(`Second ${stamp}`);
    await titles.first().press("Enter");
    await expect(panel.getByText(`Information Second ${stamp}`)).toBeVisible();
    const remaining = page.getByRole("button", { name: "Notifications (1)", exact: true });
    await expect(remaining).toBeVisible();
    await settled(completions);
    await page.keyboard.press("Escape");
    await expect(remaining).toBeFocused();
    await remaining.click();
    await expect(titles.first()).toContainText(`Second ${stamp}`);
    await page.keyboard.press("Escape");
    await settled(completions);
    expect(completions.slice(start).filter(({ path }) => pathOnly(path) === "/announcements/count"), "the seeded badge never reads the count").toHaveLength(0);
    acceptance.harness.adminSql(`UPDATE app.announcements SET withdrawn_at = now() WHERE organization_id = '${org}' AND title IN ('First ${stamp}', 'Second ${stamp}')`);
    expect(completions.slice(start).filter(({ path }) => pathOnly(path) === "/announcements")).toHaveLength(2);
    await page.reload();
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    await expect(page.getByText("Aucune notification.")).toBeVisible();
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.announcements WHERE organization_id = '${org}' AND title IN ('First ${stamp}', 'Second ${stamp}')`);
  }
});

test("staff see what they have not read and the owner sees who has read", async ({ page, browser, acceptance, completions, faults }) => {
  const { scopedStaff, manager } = JOURNEY_FIXTURES;
  const org = owner.organizationId;
  const stamp = randomUUID().slice(0, 8);
  const [first, second, old] = [`First ${stamp}`, `Second ${stamp}`, `Old ${stamp}`];
  const name = (membershipId: string, value: string) => acceptance.harness.adminSql(
    `UPDATE app.staff_memberships SET display_name = ${value} WHERE id = '${membershipId}'`);
  const desk = await browser.newPage({ baseURL: LOCAL_WEB_URL });
  const managerPage = await browser.newPage({ baseURL: LOCAL_WEB_URL });
  const bell = (on: Page, unread: number) => on.getByRole("button", { name: unread ? `Notifications (${unread})` : "Notifications", exact: true });
  const panel = desk.getByRole("dialog", { name: "Notifications" });
  const item = (title: string) => panel.locator("summary").filter({ hasText: title });
  const recorded = () => acceptance.harness.queryRows(`SELECT r.staff_membership_id AS person FROM app.announcement_reads r
    JOIN app.announcements a ON a.id = r.announcement_id WHERE a.title IN ('${first}', '${second}', '${old}')`).map(({ person }) => person);
  try {
    name(scopedStaff.staffMembershipId, "'Amina Desk'");
    name(manager.staffMembershipId, "'Karim Manager'");
    acceptance.harness.adminSql(`INSERT INTO app.announcements(organization_id, created_by, title, body, published_at, reads_tracked)
      SELECT '${org}', '${owner.staffMembershipId}', entries.title, 'Texte ' || entries.title, entries.published, entries.tracked
      FROM (VALUES ('${old}', now() - interval '2 minutes', false), ('${first}', now() - interval '1 minute', true), ('${second}', now(), true)
      ) AS entries(title, published, tracked)`);
    await settled(completions);
    const start = completions.length;
    const calls = () => completions.slice(start).map(({ method, path }) => `${method} ${pathOnly(path)}`).filter(call => call.includes("/announcements"));
    const writes = () => calls().filter(call => call === "POST /announcements/:id/read").length;

    await signIn(desk, scopedStaff);
    await bell(desk, 2).click();
    await expect(panel).toContainText("Le propriétaire de la salle voit quelles annonces vous avez lues.");
    await expect(item(first)).toContainText("Non lue");
    await expect(item(second)).toContainText("Non lue");
    await expect(item(old)).not.toContainText(/lue/i);
    await desk.keyboard.press("Escape");
    await expect(bell(desk, 2), "opening the bell marks nothing").toBeVisible();
    expect(recorded()).toEqual([]);

    faults.push({ path: "/announcements/:id/read", status: 503, method: "POST" });
    await bell(desk, 2).click();
    await item(second).click();
    await expect.poll(writes).toBe(1);
    await expect(bell(desk, 2), "an unsaved reading stays unread").toBeVisible();
    await expect(item(second)).toContainText("Non lue");
    await expect(panel.getByText(`Texte ${second}`)).toBeVisible();
    await item(second).click();
    await item(second).click();
    await expect(item(second)).toContainText("Lue");
    await expect(bell(desk, 1)).toBeVisible();
    await expect.poll(recorded).toEqual([scopedStaff.staffMembershipId]);
    await item(second).click();
    await item(second).click();
    await item(old).click();
    await expect(panel.getByText(`Texte ${old}`)).toBeVisible();
    await settled(completions);
    expect(calls(), "two openings of the bell, one failed write and one retry").toEqual([
      "GET /announcements", "GET /announcements", "POST /announcements/:id/read", "POST /announcements/:id/read",
    ]);
    await desk.reload();
    await expect(bell(desk, 1), "the reading is kept").toBeVisible();
    await signIn(managerPage, manager);
    await expect(bell(managerPage, 2), "another person keeps their own state").toBeVisible();

    await signIn(page, owner);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(scoped("/dashboard/announcements"));
    const card = (title: string) => page.getByRole("region", { name: "Historique des annonces" }).locator("[data-slot=card]").filter({ hasText: title });
    await expect(card(first)).toContainText(/0 \/ \d+ lues/);
    await expect(card(second)).toContainText(/1 \/ \d+ lues/);
    await expect(card(old)).toContainText("Lectures non suivies");
    await card(second).getByRole("button", { name: `Voir les lectures : ${second}` }).click();
    const readers = page.getByRole("group", { name: `Lectures : ${second}` });
    await expect(readers.getByRole("region", { name: "Non lue", exact: true })).toContainText("Karim Manager");
    await expect(readers.getByRole("region", { name: "Lue", exact: true })).toContainText("Amina Desk");
    await expect(readers.getByRole("region", { name: "Lue", exact: true }).getByRole("listitem")).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the readings fit a phone").toBe(true);
  } finally {
    faults.length = 0;
    await desk.close();
    await managerPage.close();
    name(scopedStaff.staffMembershipId, "NULL");
    name(manager.staffMembershipId, "NULL");
    acceptance.harness.adminSql(`DELETE FROM app.announcements WHERE organization_id = '${org}' AND title IN ('${first}', '${second}', '${old}')`);
  }
});

test("a page restored from history does not bring back a read announcement", async ({ page, acceptance, completions }) => {
  const org = owner.organizationId;
  const stamp = randomUUID().slice(0, 8);
  const sidebar = page.getByRole("complementary", { name: "Menu latéral" });
  const bell = (unread: number) => page.getByRole("button", { name: `Notifications (${unread})`, exact: true });
  acceptance.harness.adminSql(`INSERT INTO app.announcements(organization_id, created_by, title, body, published_at)
    VALUES ('${org}', '${owner.staffMembershipId}', 'First ${stamp}', 'Texte complet', now() - interval '1 minute'),
      ('${org}', '${owner.staffMembershipId}', 'Second ${stamp}', 'Texte complet', now())`);
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signIn(page, owner);
    await sidebar.getByRole("link", { name: "Membres", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Membres" })).toBeVisible();
    await bell(2).click();
    await page.getByRole("dialog", { name: "Notifications" }).locator("summary").filter({ hasText: `First ${stamp}` }).click();
    await expect(bell(1)).toBeVisible();
    await settled(completions);
    await page.keyboard.press("Escape");
    await sidebar.getByRole("link", { name: "Formules", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Formules" })).toBeVisible();
    await expect(bell(1)).toBeVisible();
    await settled(completions);
    const from = completions.length;
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "Membres" })).toBeVisible();
    await settled(completions);
    await expect(bell(1)).toBeVisible();
    expect(completions.slice(from).filter(({ path }) => path.startsWith("/announcements")), "the return needs no announcement request").toHaveLength(0);
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.announcements WHERE organization_id = '${org}' AND title IN ('First ${stamp}', 'Second ${stamp}')`);
  }
});

const outageTest = journeyTest.extend<{}, { outage: { pending: boolean } }>({
  outage: [{ pending: true }, { scope: "worker" }],
  webApiResponseStatus: [async ({ outage }, use) => {
    await use(({ path }) => {
      if (pathOnly(path) !== "/announcements" || !outage.pending) return undefined;
      outage.pending = false;
      return 503;
    });
  }, { scope: "worker" }],
});

outageTest("notification bell can retry without blocking the dashboard", async ({ page }) => {
  await signIn(page, owner);
  await page.getByRole("button", { name: "Notifications", exact: true }).click();
  await expect(page.getByText("Notifications indisponibles.")).toBeVisible();
  await page.getByRole("button", { name: "Réessayer" }).click();
  await expect(page.getByText("Aucune notification.")).toBeVisible();
});

test("a cashier's bell and banner carry only their own site's announcements", async ({ page, acceptance, completions, holds, faults }) => {
  const { scopedStaff } = JOURNEY_FIXTURES;
  const org = owner.organizationId;
  const stamp = randomUUID();
  const [own, later, other] = [`Own site ${stamp}`, `Own site again ${stamp}`, `Other site ${stamp}`];
  const publish = (title: string, siteId: string) => acceptance.harness.adminSql(`
    INSERT INTO app.announcements(organization_id, created_by, title, body, priority, targeted)
    VALUES ('${org}', '${owner.staffMembershipId}', '${title}', 'Texte complet', 'important', true);
    INSERT INTO app.announcement_sites(organization_id, announcement_id, site_id, published_at)
    SELECT organization_id, id, '${siteId}', published_at FROM app.announcements
    WHERE organization_id = '${org}' AND title = '${title}';
  `);
  const changed = () => page.evaluate(() => window.dispatchEvent(new Event("gymtrack:announcements-changed")));
  const banner = page.getByRole("region", { name: "Annonce importante" });
  const anyBell = page.getByRole("button", { name: /^Notifications/ });
  const oneBell = page.getByRole("button", { name: "Notifications (1)", exact: true });
  const emptyBell = page.getByRole("button", { name: "Notifications", exact: true });
  const panel = page.getByRole("dialog", { name: "Notifications" });
  try {
    publish(own, site.id);
    publish(other, JOURNEY_SITES.secondary.id);
    await settled(completions);
    const start = completions.length;
    const reads = () => completions.slice(start).map(({ path }) => pathOnly(path)).filter(path => path.startsWith("/announcements"));
    await signIn(page, scopedStaff);
    await expect(banner).toContainText(own);
    await expect(banner).not.toContainText(other);
    await expect(oneBell).toBeVisible();
    await settled(completions);
    expect(reads(), "the workspace seeds a cashier's bell without a request").toEqual([]);

    const release = hold(holds, "/announcements");
    try {
      await oneBell.click();
      await expect(panel.getByRole("status")).toHaveText("Chargement…");
    } finally {
      release();
    }
    await expect(panel.locator("summary")).toHaveCount(1);
    await expect(panel.locator("summary")).toContainText(own);
    await expect(panel).not.toContainText(other);
    await settled(completions);
    expect(reads(), "one opening takes one feed read").toEqual(["/announcements"]);
    await page.keyboard.press("Escape");

    acceptance.harness.adminSql(`UPDATE app.announcements SET withdrawn_at = now() WHERE organization_id = '${org}' AND title = '${own}'`);
    await changed();
    await expect(emptyBell).toBeVisible();
    await expect(banner).toHaveCount(0);
    await emptyBell.click();
    await expect(panel.getByText("Aucune notification.")).toBeVisible();
    await expect(panel).not.toContainText(other);
    await page.keyboard.press("Escape");

    await settled(completions);
    faults.push({ path: "/announcements", status: 503 });
    await emptyBell.click();
    await expect(panel.getByText("Notifications indisponibles.")).toBeVisible();
    await panel.getByRole("button", { name: "Réessayer" }).click();
    await expect(panel.getByText("Aucune notification.")).toBeVisible();
    await page.keyboard.press("Escape");

    publish(later, site.id);
    await changed();
    await expect(banner).toContainText(later);
    await expect(oneBell).toBeVisible();
    acceptance.harness.adminSql(`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = '${scopedStaff.staffMembershipId}'`);
    await changed();
    await expect(anyBell).toHaveCount(0);
    await expect(banner).toHaveCount(0);
  } finally {
    faults.length = 0;
    acceptance.harness.adminSql(`
      UPDATE app.staff_memberships SET revoked_at = NULL WHERE id = '${scopedStaff.staffMembershipId}';
      DELETE FROM app.announcement_sites WHERE organization_id = '${org}'
        AND announcement_id IN (SELECT id FROM app.announcements WHERE title IN ('${own}', '${later}', '${other}'));
      DELETE FROM app.announcements WHERE organization_id = '${org}' AND title IN ('${own}', '${later}', '${other}');
    `);
  }
});

test("notification bell rejects a delayed response after another tab changes account", async ({ page, context, acceptance }) => {
  const stamp = randomUUID();
  const org = owner.organizationId;
  acceptance.harness.adminSql(`
    INSERT INTO app.announcements(organization_id, created_by, title, body)
    SELECT organization_id, id, '${stamp}', 'Private message'
    FROM app.staff_memberships WHERE organization_id = '${org}' AND auth_user_id = '${owner.userId}';
  `);
  const delayed = await context.newPage();
  let release!: () => void;
  let captured!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { captured = resolve; });
  try {
    await signIn(page, owner);
    const bell = page.getByRole("button", { name: "Notifications (1)", exact: true });
    await bell.click();
    await expect(page.getByText(stamp)).toBeVisible();
    await delayed.route("**/dashboard**", async route => {
      if (!route.request().headers()["next-action"]) return route.continue();
      const response = await route.fetch();
      captured();
      await hold;
      await route.fulfill({ response });
    });
    await delayed.goto(scoped("/dashboard"));
    await delayed.getByRole("button", { name: "Notifications (1)", exact: true }).click();
    await ready;
    const other = await context.newPage();
    await other.goto(LOCAL_WEB_URL + "/logout");
    await other.waitForURL(url => url.pathname === "/");
    await signIn(other, JOURNEY_FIXTURES.manager);
    const completed = delayed.waitForResponse(response => Boolean(response.request().headers()["next-action"]));
    release();
    await completed;
    await delayed.bringToFront();
    await test.step("reject the previous session feed", async () => {
      await expect(delayed.getByRole("button", { name: /^Notifications/ }), "previous session bell must disappear").toHaveCount(0);
      await page.bringToFront();
      await expect(page.getByText(stamp)).toHaveCount(0);
      await expect(bell).toHaveCount(0);
    });
  } finally {
    release();
    acceptance.harness.adminSql(`DELETE FROM app.announcements WHERE organization_id = '${org}' AND title = '${stamp}'`);
  }
});

const publicationTest = journeyTest.extend<{}, { publication: { pending: boolean } }>({
  publication: [{ pending: true }, { scope: "worker" }],
  webApiResponseStatus: [async ({ publication }, use) => {
    await use(({ method, path }) => {
      if (!publication.pending || method !== "POST" || path !== "/announcements") return undefined;
      publication.pending = false;
      return 503;
    });
  }, { scope: "worker" }],
});

publicationTest("owner publishes an announcement for staff and preserves withdrawn history", async ({ page, browser, acceptance }) => {
  const title = "Horaires " + randomUUID();
  const message = "Ouverture à 9 h demain.";
  const staff = await browser.newPage({ baseURL: LOCAL_WEB_URL });
  const path = scoped("/dashboard/announcements");
  try {
    await signIn(page, owner);
    await page.goto(path);
    await page.getByLabel("Titre", { exact: true }).fill(title);
    const preview = page.getByRole("button", { name: "Vérifier avant de publier", exact: true });
    await expect(preview).toBeDisabled();
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(message);
    await preview.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Toute l’équipe");
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await expect(preview, "cancelling returns the focus to the button").toBeFocused();
    await expect(page.getByLabel("Titre", { exact: true })).toHaveValue(title);
    await page.getByRole("radio", { name: "Sites", exact: true }).check();
    await expect(preview).toBeDisabled();
    await expect(page.getByRole("checkbox", { name: JOURNEY_SITES.foreign.name })).toHaveCount(0);
    await page.getByRole("checkbox", { name: site.name }).check();
    await expect(page.getByRole("radio", { name: "Normale" })).toBeChecked();
    await page.getByRole("radio", { name: "Importante" }).check();
    await page.getByLabel(/Expiration facultative/).fill("2099-01-10T12:00");
    await preview.click();
    await expect(dialog).toContainText(site.name);
    await expect(dialog).not.toContainText(JOURNEY_SITES.secondary.name);
    await expect(dialog).toContainText("12:00");
    await expect(dialog).toContainText("Importante");
    await dialog.getByRole("button", { name: "Publier" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Opération non confirmée");
    await expect(page.getByText(/Annonce publiée/), "an unconfirmed result is never shown as published").toHaveCount(0);
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await expect(page.getByLabel("Titre", { exact: true })).toHaveValue(title);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(message);
    await preview.click();
    const desktop = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    await dialog.getByRole("button", { name: "Publier" }).click();
    const published = page.getByRole("status").filter({ hasText: "Annonce publiée : " + title });
    await expect(published).toBeFocused();
    await expect(published, "the message is visible on a phone without scrolling").toBeInViewport({ ratio: 1 });
    if (desktop) await page.setViewportSize(desktop);
    const history = page.getByRole("region", { name: "Historique des annonces" });
    await expect(history.getByText(title)).toBeVisible();
    await publicationTest.step("Verify Casablanca expiry", async () => {
      const rows = acceptance.harness.queryRows(`SELECT expires_at AS expiry FROM app.announcements
        WHERE organization_id = '${owner.organizationId}' AND title = '${title}'`);
      expect(rows, "the retry published once").toHaveLength(1);
      const [saved] = rows;
      const localTime = new Intl.DateTimeFormat("sv-SE", {
        timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
      });
      expect(localTime.format(new Date(String(saved?.expiry))), "saved Casablanca expiry matches preview").toBe("2099-01-10 12:00");
    });
    await expect(history.getByText(site.name, { exact: false })).toBeVisible();
    await expect(page.getByLabel("Titre", { exact: true })).toHaveValue("");
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("");
    await expect(page.getByRole("button", { name: "Notifications (1)", exact: true })).toBeVisible();
    const draftTitle = "Brouillon " + randomUUID();
    const draftMessage = "Brouillon conservé pendant le retrait.";
    await page.getByLabel("Titre", { exact: true }).fill(draftTitle);
    await expect(published, "a new announcement clears the previous message").toHaveCount(0);
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(draftMessage);
    await signIn(staff, JOURNEY_FIXTURES.manager);
    await staff.getByRole("button", { name: "Notifications (1)", exact: true }).click();
    await expect(staff.getByRole("region", { name: "Annonce importante" })).toContainText(title);
    await staff.getByRole("dialog", { name: "Notifications" }).getByText(title).click();
    await expect(staff.getByRole("dialog", { name: "Notifications" }).getByText(message)).toBeVisible();
    await expect.poll(() => acceptance.harness.queryRows(`SELECT r.read_at FROM app.announcement_reads r JOIN app.announcements a ON a.id = r.announcement_id
      WHERE a.title = '${title}' AND r.staff_membership_id = '${JOURNEY_FIXTURES.manager.staffMembershipId}'`).length, { message: "opening the text records one reading" }).toBe(1);
    await staff.keyboard.press("Escape");
    const moveManager = (siteId: string) => acceptance.harness.adminSql(
      `UPDATE app.site_assignments SET site_id = '${siteId}' WHERE staff_membership_id = '${JOURNEY_FIXTURES.manager.staffMembershipId}' AND revoked_at IS NULL`,
    );
    try {
      moveManager(JOURNEY_SITES.secondary.id);
      await staff.getByRole("button", { name: /^Notifications/ }).click();
      await expect(staff.getByText("Aucune notification.")).toBeVisible();
      await expect(staff.getByText(title)).toHaveCount(0);
      await expect(staff.getByRole("region", { name: "Annonce importante" })).toHaveCount(0);
      await expect(staff.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    } finally {
      moveManager(site.id);
    }
    await staff.goto(path);
    await expect(staff.getByText("Votre rôle ne donne pas accès à la page Annonces.")).toBeVisible();
    const withdraw = history.getByRole("button", { name: "Retirer", exact: true });
    await withdraw.click();
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await expect(withdraw, "cancelling a withdrawal returns the focus to its button").toBeFocused();
    await withdraw.click();
    await dialog.getByRole("button", { name: "Confirmer le retrait" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Annonce retirée : " + title })).toBeFocused();
    await expect(history.getByText(/Retirée le/)).toBeVisible();
    await expect(history.getByText(/^1 \/ \d+ lues$/), "a withdrawn announcement keeps its readings").toBeVisible();
    await expect(history.getByText(title)).toBeVisible();
    await expect(page).toHaveURL(path);
    await expect(page.getByLabel("Titre", { exact: true })).toHaveValue(draftTitle);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(draftMessage);
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    await staff.goto(scoped("/dashboard"));
    await staff.getByRole("button", { name: "Notifications", exact: true }).click();
    await expect(staff.getByText("Aucune notification.")).toBeVisible();
  } finally {
    await staff.close();
    acceptance.harness.adminSql(`DELETE FROM app.announcement_sites WHERE announcement_id IN
      (SELECT id FROM app.announcements WHERE organization_id = '${owner.organizationId}' AND title = '${title}');
      DELETE FROM app.announcements WHERE organization_id = '${owner.organizationId}' AND title = '${title}'`);
  }
});

journeyTest("owner publishes to one role, then to one person, and only they receive it", async ({ page, browser, acceptance }) => {
  const { scopedStaff, manager } = JOURNEY_FIXTURES;
  const stamp = randomUUID().slice(0, 8);
  const [roleTitle, personTitle] = [`Role ${stamp}`, `Person ${stamp}`];
  const name = (membershipId: string, value: string) => acceptance.harness.adminSql(
    `UPDATE app.staff_memberships SET display_name = ${value} WHERE id = '${membershipId}'`);
  const desk = await browser.newPage({ baseURL: LOCAL_WEB_URL });
  const managerPage = await browser.newPage({ baseURL: LOCAL_WEB_URL });
  const radio = (label: string) => page.getByRole("radio", { name: label, exact: true });
  const role = page.getByRole("checkbox", { name: "Journey Front Desk", exact: true });
  const preview = page.getByRole("button", { name: "Vérifier avant de publier", exact: true });
  const dialog = page.getByRole("dialog");
  const history = page.getByRole("region", { name: "Historique des annonces" });
  const total = page.getByRole("status").filter({ hasText: "1 personne recevra cette annonce" });
  try {
    name(scopedStaff.staffMembershipId, "'Amina Desk'");
    name(manager.staffMembershipId, "'Karim Manager'");
    await signIn(page, owner);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(scoped("/dashboard/announcements"));
    await page.getByLabel("Titre", { exact: true }).fill(roleTitle);
    await page.getByRole("textbox", { name: "Message", exact: true }).fill("Message choisi.");
    await radio("Rôles").check();
    await expect(preview, "a role is required").toBeDisabled();
    await role.check();
    await expect(total).toBeVisible();
    await radio("Personnes").check();
    await expect(preview, "a person is required").toBeDisabled();
    await page.getByLabel("Rechercher une personne par son nom").fill("karim");
    await expect(page.getByRole("checkbox", { name: "Amina Desk" })).toHaveCount(0);
    await page.getByRole("checkbox", { name: "Karim Manager" }).check();
    await expect(page.getByRole("list", { name: "Personnes sélectionnées" })).toContainText("Karim Manager");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "the choices fit a phone").toBe(true);
    await radio("Rôles").check();
    await expect(role, "changing the kind keeps each selection").toBeChecked();
    await expect(page.getByLabel("Titre", { exact: true })).toHaveValue(roleTitle);
    await preview.click();
    await expect(dialog).toContainText("Rôles : Journey Front Desk");
    await expect(dialog.getByRole("status")).toContainText("1 personne recevra cette annonce");
    await dialog.getByRole("button", { name: "Publier" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Annonce publiée : " + roleTitle })).toBeFocused();
    await expect(history.getByText("Rôles : Journey Front Desk")).toBeVisible();
    await expect(radio("Toute l’équipe")).toBeChecked();

    await signIn(desk, scopedStaff);
    await desk.getByRole("button", { name: "Notifications (1)", exact: true }).click();
    await expect(desk.getByRole("dialog", { name: "Notifications" })).toContainText(roleTitle);
    await signIn(managerPage, manager);
    await expect(managerPage.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();

    await page.getByLabel("Titre", { exact: true }).fill(personTitle);
    await page.getByRole("textbox", { name: "Message", exact: true }).fill("Message choisi.");
    await radio("Personnes").check();
    await page.getByLabel("Rechercher une personne par son nom").fill("karim");
    await page.getByRole("checkbox", { name: "Karim Manager" }).check();
    await preview.click();
    await expect(dialog).toContainText("Personnes : Karim Manager");
    await dialog.getByRole("button", { name: "Publier" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Annonce publiée : " + personTitle })).toBeFocused();
    await expect(history.getByText("Personnes : Karim Manager")).toBeVisible();
    await managerPage.goto(scoped("/dashboard"));
    await managerPage.getByRole("button", { name: "Notifications (1)", exact: true }).click();
    await expect(managerPage.getByRole("dialog", { name: "Notifications" })).toContainText(personTitle);
    await desk.goto(scoped("/dashboard/members"));
    await expect(desk.getByRole("button", { name: "Notifications (1)", exact: true })).toBeVisible();
  } finally {
    await desk.close();
    await managerPage.close();
    name(scopedStaff.staffMembershipId, "NULL");
    name(manager.staffMembershipId, "NULL");
    const published = `SELECT id FROM app.announcements WHERE organization_id = '${owner.organizationId}' AND title IN ('${roleTitle}', '${personTitle}')`;
    acceptance.harness.adminSql(`
      DELETE FROM app.announcement_roles WHERE announcement_id IN (${published});
      DELETE FROM app.announcement_people WHERE announcement_id IN (${published});
      DELETE FROM app.announcements WHERE organization_id = '${owner.organizationId}' AND title IN ('${roleTitle}', '${personTitle}');
    `);
  }
});

journeyTest("Annonces asks in French before leaving unsaved entries and never asks after publishing", async ({ page, acceptance }) => {
  const path = scoped("/dashboard/announcements");
  const membersPath = scoped("/dashboard/members");
  const title = "Annonce unsaved " + randomUUID().slice(0, 8);
  const message = "Horaires exceptionnels demain.";
  const openMenuIfMobile = async () => {
    const toggle = page.getByRole("button", { name: "Ouvrir le menu" });
    if (await toggle.isVisible()) {
      await toggle.click();
      await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
    }
  };
  const clickMenuLink = async (name: string) => {
    await openMenuIfMobile();
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    const nav = (await drawer.isVisible()) ? drawer : page.getByRole("complementary", { name: "Menu latéral" });
    await nav.getByRole("link", { name, exact: true }).click();
  };

  try {
    await signIn(page, owner);
    await page.goto(path);
    await expect(page.getByLabel("Titre", { exact: true })).toBeVisible();

    await clickMenuLink("Membres");
    await expect(page).toHaveURL(membersPath);

    await page.goto(path);
    await page.getByLabel("Titre", { exact: true }).fill(title);
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(message);

    await clickMenuLink("Membres");
    const frDialog = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" });
    await expect(frDialog).toBeVisible();
    await expect(frDialog).toContainText("Ce que vous avez saisi sera perdu.");
    await expect(frDialog.getByRole("button", { name: "Continuer la saisie" })).toBeFocused();
    await frDialog.getByRole("button", { name: "Continuer la saisie" }).click();
    await expect(frDialog).toHaveCount(0);
    await expect(page.getByLabel("Titre", { exact: true })).toHaveValue(title);
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(message);

    await clickMenuLink("Membres");
    await expect(frDialog).toBeVisible();
    await frDialog.getByRole("button", { name: "Abandonner", exact: true }).click();
    await expect(page).toHaveURL(membersPath);

    await page.goto(path);
    await page.getByLabel("Titre", { exact: true }).fill(title);
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(message);
    await page.getByRole("button", { name: "Vérifier avant de publier", exact: true }).click();
    const previewDialog = page.getByRole("dialog");
    await expect(previewDialog).toBeVisible();
    await previewDialog.getByRole("button", { name: "Publier" }).click();
    await expect(previewDialog).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByLabel("Titre", { exact: true })).toHaveValue("");

    await clickMenuLink("Membres");
    await expect(frDialog).toHaveCount(0);
    await expect(page).toHaveURL(membersPath);
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.announcement_sites WHERE announcement_id IN
      (SELECT id FROM app.announcements WHERE organization_id = '${owner.organizationId}' AND title = '${title}');
      DELETE FROM app.announcements WHERE organization_id = '${owner.organizationId}' AND title = '${title}'`);
  }
});
