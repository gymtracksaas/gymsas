import { spawn } from "node:child_process";
import { createServer, request as sendHttp } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test as baseTest, expect, type BrowserContext, type Page } from "@playwright/test";
import { addMemberControl, membersUrl, signIn, signOut } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_API_URL, LOCAL_WEB_URL, journeyTemplatePort, pgProgram, startMemberAcceptanceHarness, type MemberAcceptanceHarness } from "./local-harness.ts";
import { FIXTURE_PASSWORD } from "./local-auth-server.ts";

const watchedPaths = {
  context: "/v1/me/context",
  onboarding: "/v1/me/onboarding",
  overview: "/dashboard-overview",
  summary: "/payments/summary",
  ledger: "/payments",
  deadlines: "/membership-deadlines",
  staff: "/staff",
};

type ApiTraffic = {
  count(path: string): number;
  responses: Map<string, { status: number; body: object | string }>;
  holdContext?: { received: () => void; release: Promise<void> };
  holdNextStaff?: { received: () => void; disconnected: () => void };
  requests: Map<string, number>;
};

const test = baseTest.extend<{}, { traffic: ApiTraffic; acceptance: MemberAcceptanceHarness }>({
  baseURL: LOCAL_WEB_URL,
  traffic: [
    {
      requests: new Map(),
      responses: new Map(),
      count(this: ApiTraffic, path) {
        return this.requests.get(path) ?? 0;
      },
    },
    { scope: "worker" },
  ],
  acceptance: [
    async ({ traffic }, use) => {
      const server = createServer((incoming, outgoing) => {
        const target = new URL(LOCAL_API_URL);
        const incomingUrl = new URL(`http://localhost${incoming.url ?? "/"}`);
        target.pathname = incomingUrl.pathname;
        target.search = incomingUrl.search;
        const path = target.pathname;
        traffic.requests.set(path, traffic.count(path) + 1);
        const heldStaff = path === watchedPaths.staff ? traffic.holdNextStaff : undefined;
        if (heldStaff) {
          delete traffic.holdNextStaff;
          outgoing.once("close", heldStaff.disconnected);
          heldStaff.received();
          return;
        }
        const override = traffic.responses.get(path);
        if (override) {
          const streamed = typeof override.body === "string";
          outgoing.writeHead(override.status, { "content-type": streamed ? "application/x-ndjson" : "application/json" });
          outgoing.end(streamed ? override.body : JSON.stringify(override.body));
          return;
        }
        const upstream = sendHttp(target, { method: incoming.method, headers: incoming.headers }, (response) => {
          const forward = () => {
            outgoing.writeHead(response.statusCode ?? 502, response.headers);
            outgoing.flushHeaders();
            response.pipe(outgoing);
          };
          const hold = path === watchedPaths.context ? traffic.holdContext : undefined;
          if (hold && response.statusCode === 200) {
            hold.received();
            void hold.release.then(forward);
          } else {
            forward();
          }
        });
        upstream.on("error", () => {
          outgoing.statusCode = 502;
          outgoing.end();
        });
        outgoing.on("close", () => upstream.destroy());
        incoming.pipe(upstream);
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Local API proxy has no TCP port");
        const acceptance = await startMemberAcceptanceHarness(["members.read"], {
          templatePort: journeyTemplatePort(),
          webApiUrl: `http://127.0.0.1:${address.port}`,
        });
        try {
          await use(acceptance);
        } finally {
          await acceptance.stop();
        }
      } finally {
        server.close();
        server.closeAllConnections();
        await once(server, "close");
      }
    },
    { scope: "worker", auto: true, timeout: 300_000 },
  ],
});

async function savePendingInvitation(page: Page) {
  await page.evaluate(() => {
    const createdAt = Date.now();
    localStorage.setItem("gymtrack:pending-invitation:v1", JSON.stringify({
      version: 1,
      token: "a".repeat(43),
      createdAt,
      expiresAt: createdAt + 60_000,
    }));
  });
}

async function replaceAccessToken(context: BrowserContext, accessToken: string) {
  const cookies = (await context.cookies()).filter(cookie => /^sb-.+-auth-token(?:\.\d+)?$/.test(cookie.name));
  expect(cookies.length, "the browser has an authenticated session cookie").toBeGreaterThan(0);
  cookies.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const encoded = cookies.map(cookie => cookie.value).join("");
  expect(encoded.startsWith("base64-"), "the fixture uses the SSR session encoding").toBe(true);
  const session = JSON.parse(Buffer.from(encoded.slice(7), "base64url").toString("utf8"));
  session.access_token = accessToken;
  session.expires_at = Math.floor(Date.now() / 1000) - 60;
  const value = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  const first = cookies[0]!;
  const name = first.name.replace(/\.\d+$/, "");
  for (const cookie of cookies) await context.clearCookies({ name: cookie.name });
  await context.addCookies([{ ...first, name, value }]);
}

test("dashboard quick member search uses a same-document transition", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  const search = page.getByRole("searchbox", { name: "Find a member" });
  await expect(search).toBeVisible();
  await page.evaluate(() => { document.documentElement.dataset.documentProbe = "dashboard-search"; });
  await search.focus();
  await expect(search).toBeFocused();
  await search.fill("quick-search-probe");
  await search.press("Enter");
  await expect(page.getByLabel("Search members", { exact: true })).toHaveValue("quick-search-probe");
  expect(new URL(page.url()).searchParams.get("organization")).toBe(owner.organizationId);
  await expect(page.locator("html")).toHaveAttribute("data-document-probe", "dashboard-search");
});

test("login waits for hydration, announces progress, and loads the dashboard with two API requests", async ({ page, traffic }) => {
  const dashboardRequests: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/dashboard") dashboardRequests.push(url.search);
  });
  let releaseScripts!: () => void;
  const scripts = new Promise<void>(resolve => { releaseScripts = resolve; });
  let releaseProvider!: () => void;
  const provider = new Promise<void>(resolve => { releaseProvider = resolve; });
  await page.addInitScript(() => {
    if (location.pathname !== "/login") return;
    new MutationObserver(() => {
      const status = document.querySelector('p[role="status"][aria-live="polite"]');
      if (status?.textContent === "Opening workspace…") {
        sessionStorage.setItem("observed-login-handoff", status.textContent);
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.route("**/auth/v1/token?**", async route => {
    await provider;
    await route.continue();
  });
  const pattern = /\/_next\/static\/.*\.js(?:\?|$)/;
  await page.route(pattern, async route => {
    await scripts;
    await route.continue();
  });
  try {
    await page.goto(`${LOCAL_WEB_URL}/login`, { waitUntil: "commit" });
    const email = page.getByLabel("Email", { exact: true });
    const password = page.getByLabel("Password", { exact: true });
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    await test.step("login controls wait for client hydration", async () => {
      await expect(email, "email waits for hydration").toBeDisabled();
      await expect(password).toBeDisabled();
      await expect(submit).toBeDisabled();
    });
    releaseScripts();
    await expect(email).toBeEnabled();
    await expect(password).toBeEnabled();
    await expect(submit).toBeEnabled();
    await email.fill(JOURNEY_FIXTURES.owner.email);
    await password.fill(FIXTURE_PASSWORD);
    const before = new Map(traffic.requests);
    await submit.click({ noWaitAfter: true });
    const progress = page.getByRole("status").filter({ hasText: /Signing in|Opening workspace/ });
    await expect(progress).toHaveText("Signing in…");
    await expect(email).toBeDisabled();
    await expect(password).toBeDisabled();
    releaseProvider();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(await page.evaluate(() => sessionStorage.getItem("observed-login-handoff"))).toBe("Opening workspace…");
    await expect(page.getByRole("link", { name: "Open the cash ledger" })).toBeVisible();
    for (const title of ["Expiring soon", "Expired"]) {
      await expect(page.getByRole("region", { name: title, exact: true })
        .getByRole("link", { name: "View all" })).toBeVisible();
    }
    const loginRequests = Object.fromEntries(
      [...traffic.requests]
        .map(([path, count]) => [path, count - (before.get(path) ?? 0)] as const)
        .filter(([, count]) => count > 0),
    );
    expect(loginRequests).toEqual({
      [watchedPaths.context]: 1,
      [watchedPaths.overview]: 1,
    });
    expect(dashboardRequests.filter(search => search.includes("invitation=checked"))).toEqual([]);
  } finally {
    releaseProvider();
    releaseScripts();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("both deadline cards render during Owner login while cash is blocked", async ({ page, acceptance, traffic }) => {
  const contextBefore = traffic.count(watchedPaths.context);
  const overviewBefore = traffic.count(watchedPaths.overview);

  const lock = spawn(pgProgram("psql"), [
    "-X", "-qAt", "-v", "ON_ERROR_STOP=1", acceptance.harness.adminDatabaseUrl,
  ], {
    stdio: ["pipe", "pipe", "ignore"],
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^PG/i.test(name))),
  });
  const closed = once(lock, "close");
  try {
    lock.stdin.write("BEGIN; LOCK TABLE app.payments IN ACCESS EXCLUSIVE MODE; SELECT 1;\n");
    await Promise.race([
      once(lock.stdout, "data"),
      closed.then(() => { throw new Error("Could not acquire the disposable payments lock"); }),
    ]);

    await signIn(page, JOURNEY_FIXTURES.owner);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("link", { name: "New member & cash" })).toBeVisible();
    await expect(page.getByLabel("Find a member")).toBeVisible();
    for (const title of ["Expiring soon", "Expired"]) {
      const deadline = page.getByRole("region", { name: title, exact: true });
      await expect(deadline.getByRole("link", { name: "View all" })).toBeVisible();
      await expect(deadline.getByText(/temporarily unavailable/)).toHaveCount(0);
    }
    expect(traffic.count(watchedPaths.context) - contextBefore).toBe(1);
    expect(traffic.count(watchedPaths.overview) - overviewBefore).toBe(1);
    await expect(page.getByRole("region", { name: "Cash overview" })).toHaveAttribute("aria-busy", "true");
  } finally {
    lock.stdin.end("ROLLBACK;\n");
    await closed;
  }
  await expect(page.getByRole("heading", { name: "Cash overview" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the cash ledger" })).toBeVisible();
});

test("a second tab can save an invitation before dashboard hydration without starting widgets", async ({ page, context, traffic }) => {
  const sibling = await context.newPage();
  await sibling.goto("/login");
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(JOURNEY_FIXTURES.owner.email);
  await page.getByLabel("Password", { exact: true }).fill(FIXTURE_PASSWORD);

  let releaseScripts!: () => void;
  const scripts = new Promise<void>(resolve => { releaseScripts = resolve; });
  const pattern = /\/_next\/static\/.*\.js(?:\?|$)/;
  await page.route(pattern, async route => {
    await scripts;
    await route.continue();
  });
  const summaryBefore = traffic.count(watchedPaths.summary);
  const deadlinesBefore = traffic.count(watchedPaths.deadlines);
  const overviewBefore = traffic.count(watchedPaths.overview);
  try {
    await page.getByRole("button", { name: "Sign in", exact: true }).click({ noWaitAfter: true });
    await expect(page).toHaveURL(/\/dashboard\?entry=login$/);
    await expect(page.getByRole("status").filter({ hasText: "Loading dashboard" })).toBeAttached();
    await expect(page.getByRole("heading", { name: "Front desk" })).toHaveCount(0);
    await savePendingInvitation(sibling);
    releaseScripts();
    await expect(page).toHaveURL(/\/invite$/);
    expect(traffic.count(watchedPaths.summary)).toBe(summaryBefore);
    expect(traffic.count(watchedPaths.deadlines)).toBe(deadlinesBefore);
    expect(traffic.count(watchedPaths.overview)).toBe(overviewBefore);
  } finally {
    releaseScripts();
    await page.unrouteAll({ behavior: "wait" });
    await sibling.close();
  }
});

test("a pending invitation saved during successful context loading wins before overview dispatch", async ({ page, context, traffic }) => {
  const sibling = await context.newPage();
  try {
    await sibling.goto("/login");
    let markReceived!: () => void;
    const received = new Promise<void>(resolve => { markReceived = resolve; });
    let releaseContext!: () => void;
    const release = new Promise<void>(resolve => { releaseContext = resolve; });
    traffic.holdContext = { received: markReceived, release };
    const overviewBefore = traffic.count(watchedPaths.overview);
    try {
      await page.goto("/login");
      await page.getByLabel("Email", { exact: true }).fill(JOURNEY_FIXTURES.owner.email);
      await page.getByLabel("Password", { exact: true }).fill(FIXTURE_PASSWORD);
      await page.getByRole("button", { name: "Sign in", exact: true }).click({ noWaitAfter: true });
      await received;
      await savePendingInvitation(sibling);
      releaseContext();
      await expect(page).toHaveURL(/\/invite$/);
      expect(traffic.count(watchedPaths.overview)).toBe(overviewBefore);
    } finally {
      releaseContext();
      delete traffic.holdContext;
    }
  } finally {
    await sibling.close();
  }
});

test("direct login still detects a late invitation during a context-only outage", async ({ page, context, traffic }) => {
  const sibling = await context.newPage();
  await sibling.goto("/login");
  const onboardingBefore = traffic.count(watchedPaths.onboarding);
  const widgets = [watchedPaths.overview, watchedPaths.summary, watchedPaths.ledger, watchedPaths.deadlines];
  const widgetCounts = widgets.map(path => traffic.count(path));
  traffic.responses.set(watchedPaths.context, { status: 503, body: { code: "SERVICE_UNAVAILABLE" } });
  try {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(JOURNEY_FIXTURES.owner.email);
    await page.getByLabel("Password", { exact: true }).fill(FIXTURE_PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Dashboard is temporarily unavailable" })).toBeVisible();
    expect(traffic.count(watchedPaths.onboarding) - onboardingBefore).toBe(1);
    await expect(page.getByRole("heading", { name: "Front desk" })).toHaveCount(0);
    await savePendingInvitation(sibling);
    await expect(page).toHaveURL(/\/invite$/);
    expect(widgets.map(path => traffic.count(path))).toEqual(widgetCounts);
  } finally {
    traffic.responses.delete(watchedPaths.context);
    await sibling.close();
  }
});

test("a context-only outage keeps workspace access closed and lets a pending invitation win", async ({ page, traffic }) => {
  await signIn(page, JOURNEY_FIXTURES.owner);
  await expect(page).toHaveURL(/\/dashboard$/);
  const onboardingBefore = traffic.count(watchedPaths.onboarding);
  traffic.responses.set(watchedPaths.context, { status: 503, body: { code: "SERVICE_UNAVAILABLE" } });
  try {
    await page.goto("/start");
    await expect(page.getByRole("heading", { name: "We could not load your workspaces" })).toBeVisible();
    await expect(page).toHaveURL(/\/start$/);
    expect(traffic.count(watchedPaths.onboarding)).toBeGreaterThan(onboardingBefore);

    await savePendingInvitation(page);
    await page.reload();
    await expect(page).toHaveURL(/\/invite$/);
  } finally {
    traffic.responses.delete(watchedPaths.context);
  }
});

for (const [role, fixture] of [
  ["Manager", JOURNEY_FIXTURES.manager],
  ["custom staff", JOURNEY_FIXTURES.scopedStaff],
  ["denied", JOURNEY_FIXTURES.owner],
  ["credential-gated", JOURNEY_FIXTURES.owner],
] as const) {
  test(`${role} dashboard and ledger dispatch no revenue requests`, async ({ page, traffic }) => {
    const summaryBefore = traffic.count(watchedPaths.summary);
    const overviewBefore = traffic.count(watchedPaths.overview);
    const ledgerBefore = traffic.count(watchedPaths.ledger);
    if (role === "denied") traffic.responses.set(watchedPaths.context, { status: 403, body: { code: "FORBIDDEN" } });
    if (role === "credential-gated") {
      traffic.responses.set(watchedPaths.context, { status: 403, body: { code: "CREDENTIAL_REVOKED" } });
      traffic.responses.set(watchedPaths.onboarding, {
        status: 200,
        body: { credentialState: "revoked", nextStep: "await_admin_reissue", canChangePassword: false, expiresAt: null },
      });
    }
    try {
      await signIn(page, fixture);
      if (role === "denied") await expect(page).toHaveURL(/\/no-access$/);
      else if (role === "credential-gated") {
        await expect(page.getByRole("heading", { name: "Credential access revoked" })).toBeVisible();
      }
      else {
        await expect(page).toHaveURL(/\/dashboard$/);
        await expect(page.getByRole("heading", { name: "Front desk" })).toBeVisible();
        await expect(page.getByRole("region", { name: "Cash overview" })).toHaveCount(0);
        if (role === "Manager") {
          await expect(page.getByRole("region", { name: "Expiring soon", exact: true })
            .getByRole("link", { name: "View all" })).toBeVisible();
        }
      }
      expect(traffic.count(watchedPaths.overview) - overviewBefore).toBe(role === "Manager" ? 1 : 0);
      await page.goto(`/dashboard/payments?organization=${fixture.organizationId}`);
      await expect(page.getByRole("heading", { name: "Caisse", exact: true })).toBeHidden();
      expect(traffic.count(watchedPaths.summary)).toBe(summaryBefore);
      expect(traffic.count(watchedPaths.ledger)).toBe(ledgerBefore);
    } finally {
      traffic.responses.delete(watchedPaths.context);
      traffic.responses.delete(watchedPaths.onboarding);
    }
  });
}

test("Owner dashboard isolates a failed cash widget and the ledger still loads", async ({ page, traffic }) => {
  await signIn(page, JOURNEY_FIXTURES.owner);
  await expect(page.getByRole("link", { name: "Open the cash ledger" })).toBeVisible();
  const overviewBefore = traffic.count(watchedPaths.overview);
  const ledgerBefore = traffic.count(watchedPaths.ledger);
  const deadlinePage = { items: [], hasMore: false };
  traffic.responses.set(watchedPaths.overview, {
    status: 200,
    body: [JSON.stringify({ upcoming: deadlinePage }), JSON.stringify({ expired: deadlinePage }), JSON.stringify({ summary: null }), ""].join("\n"),
  });
  try {
    await page.goto("/dashboard");
    await expect(page.getByRole("region", { name: "Cash overview" }).getByRole("status"))
      .toContainText("temporarily unavailable");
    expect(traffic.count(watchedPaths.overview)).toBe(overviewBefore + 1);
    for (const title of ["Expiring soon", "Expired"]) {
      const sibling = page.getByRole("region", { name: title, exact: true });
      await expect(sibling.getByRole("link", { name: "View all" })).toBeVisible();
      await expect(sibling.getByText(/temporarily unavailable/)).toHaveCount(0);
    }
    await page.getByLabel("Find a member").fill("nobodymatches");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByRole("heading", { name: "No matching members" })).toBeVisible();
    await page.goto(`/dashboard/payments?organization=${JOURNEY_FIXTURES.owner.organizationId}`);
    await expect(page.getByRole("heading", { name: "Caisse", exact: true })).toBeVisible();
    expect(traffic.count(watchedPaths.ledger)).toBe(ledgerBefore + 1);
  } finally {
    traffic.responses.delete(watchedPaths.overview);
  }
});

test("Payments collector search cancels a superseded upstream request and displays the latest match", async ({ page, traffic }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(`/dashboard/payments?organization=${owner.organizationId}`);
  const input = page.getByRole("combobox", { name: "Encaissé par" });
  await page.getByRole("button", { name: "Afficher les encaisseurs", exact: true }).click();
  await expect(page.getByRole("option", { name: new RegExp(JOURNEY_FIXTURES.manager.userId) })).toBeVisible();

  let markReceived!: () => void;
  const received = new Promise<void>(resolve => { markReceived = resolve; });
  let disconnected = false;
  traffic.holdNextStaff = { received: markReceived, disconnected: () => { disconnected = true; } };
  try {
    await input.fill(JOURNEY_FIXTURES.manager.userId);
    await received;
    await input.fill(JOURNEY_FIXTURES.owner.userId);
    await expect(page.getByRole("option", { name: new RegExp(JOURNEY_FIXTURES.owner.userId) })).toBeVisible();
    await expect(page.getByRole("option", { name: new RegExp(JOURNEY_FIXTURES.manager.userId) })).toHaveCount(0);
    await expect(page.getByText("La recherche d’encaisseurs est indisponible.")).toHaveCount(0);
    await expect.poll(() => disconnected, {
      timeout: 3_000,
      message: "The first upstream socket closes before its API transport timeout",
    }).toBe(true);
  } finally {
    delete traffic.holdNextStaff;
  }
});

test("Payments finds a deactivated collector beyond the unfiltered first page", async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const organizationId = randomUUID();
  const collectorId = randomUUID();
  acceptance.harness.adminSql(`
    INSERT INTO app.organizations (id, name, slug, status)
    VALUES ('${organizationId}', 'Collector search gym', 'collector-${organizationId}', 'active');
    INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
    VALUES ('${organizationId}', '${owner.userId}', 'owner');
    WITH users AS (
      INSERT INTO auth.users (id) SELECT gen_random_uuid() FROM generate_series(1, 100) RETURNING id
    )
    INSERT INTO app.staff_memberships (organization_id, auth_user_id, role, created_at)
    SELECT '${organizationId}', id, 'manager', '2025-01-01' FROM users;
    INSERT INTO auth.users (id) VALUES ('${collectorId}');
    INSERT INTO app.staff_memberships (organization_id, auth_user_id, role, display_name, revoked_at)
    VALUES ('${organizationId}', '${collectorId}', 'manager', 'Desk%_! North', now());
  `);
  await signIn(page, owner);
  await page.goto(`/dashboard/payments?organization=${organizationId}`);
  await page.getByRole("button", { name: "Afficher les encaisseurs", exact: true }).click();
  const loadMore = page.getByRole("button", { name: "Afficher plus d’encaisseurs" });
  const collector = page.getByRole("option", { name: /Desk%_! North/ });
  await expect(loadMore).toBeVisible();
  await expect(collector).toHaveCount(0);
  await page.getByRole("combobox", { name: "Encaissé par" }).fill("esk%_!");
  await expect(collector).toContainText("Compte désactivé");
  await expect(loadMore).toHaveCount(0);
  await page.getByRole("combobox", { name: "Encaissé par" }).fill("assistant-inexistant");
  await expect(page.getByText("Aucun encaisseur ne correspond à « assistant-inexistant ».")).toBeVisible();
  await expect(page.getByRole("option", { name: /Tous les encaisseurs/ })).toBeVisible();
});

test("Owner payments collector lookup stays lazy and commits the exact filter", async ({ page, traffic }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const primary = JOURNEY_SITES.primary;
  const managerCollector = new RegExp(JOURNEY_FIXTURES.manager.userId);
  await signIn(page, owner);

  const staffBefore = traffic.count(watchedPaths.staff);
  const ledgerBefore = traffic.count(watchedPaths.ledger);

  await page.goto(`/dashboard/payments?organization=${owner.organizationId}`);
  await expect(page.getByRole("heading", { name: "Caisse", exact: true })).toBeVisible();
  await expect(page.locator("#ledger-site")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Afficher les encaisseurs", exact: true })).toBeEnabled();

  expect(traffic.count(watchedPaths.staff) - staffBefore, "unfiltered ledger hydration fetches no staff").toBe(0);
  expect(traffic.count(watchedPaths.ledger) - ledgerBefore, "unfiltered ledger hydration fetches the ledger once").toBe(1);

  await page.locator("#ledger-site").selectOption(primary.id);
  await expect(page).toHaveURL(new RegExp(`siteId=${primary.id}`));
  await expect(page.getByRole("heading", { name: "Caisse", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Afficher les encaisseurs", exact: true })).toBeEnabled();

  const staffOpenBefore = traffic.count(watchedPaths.staff);
  await page.getByRole("button", { name: "Afficher les encaisseurs", exact: true }).click();
  await expect.poll(() => traffic.count(watchedPaths.staff) - staffOpenBefore, { timeout: 20_000 }).toBe(1);
  const managerOption = page.getByRole("option", { name: managerCollector });
  await expect(managerOption).toBeVisible();

  const collectorInput = page.getByRole("combobox", { name: "Encaissé par" });
  await collectorInput.focus();
  await collectorInput.fill(JOURNEY_FIXTURES.manager.userId);
  await expect(managerOption).toBeVisible();
  const managerOptionId = await managerOption.getAttribute("id");
  for (let attempts = 0; attempts < 10; attempts += 1) {
    if ((await collectorInput.getAttribute("aria-activedescendant")) === managerOptionId) break;
    await page.keyboard.press("ArrowDown");
  }
  await expect(collectorInput).toHaveAttribute("aria-activedescendant", managerOptionId ?? "");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`recordedByAuthUserId=${JOURNEY_FIXTURES.manager.userId}`));
  await expect(page).toHaveURL(new RegExp(`siteId=${primary.id}`));

  await page.getByRole("button", { name: "Afficher les encaisseurs", exact: true }).click();
  await page.getByRole("option", { name: "Tous les encaisseurs" }).click();
  await expect(page).not.toHaveURL(/recordedByAuthUserId=/);

  await page.goto(`/dashboard/payments?organization=${owner.organizationId}&recordedByAuthUserId=00000000-0000-4000-8000-000000000999`);
  await expect(page.getByRole("heading", { name: "Caisse", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Afficher les encaisseurs", exact: true }).click();
  await expect(page.getByText("Auteur inconnu")).toBeVisible();
});

test("an expired access token refreshes across tabs and revoked refresh cannot submit an open form", async ({ page, context, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const firstName = `Expired${randomUUID()}`;
  await signIn(page, owner);
  const second = await context.newPage();
  try {
    await test.step("refresh an expired signed token through a protected request", async () => {
      await replaceAccessToken(context, acceptance.auth.tokenFor(owner, -60));
      await second.goto(membersUrl(owner.organizationId));
      await expect(second.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
      await page.goto(membersUrl(owner.organizationId));
      await expect(page.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
    });
    await addMemberControl(page).click();
    const dialog = page.getByRole("dialog", { name: "Add member" });
    await dialog.getByLabel("Site", { exact: true }).selectOption(JOURNEY_SITES.primary.id);
    await dialog.getByLabel("First name", { exact: true }).fill(firstName);
    await dialog.getByLabel("Last name", { exact: true }).fill("Expired");
    await test.step("reject expired access after refresh revocation without a member write", async () => {
      acceptance.auth.revokeSessions(owner);
      await replaceAccessToken(context, acceptance.auth.tokenFor(owner, -60));
      await dialog.getByRole("button", { name: "Create member", exact: true }).click();
      await expect(page).toHaveURL(/\/login(?:\?|$)/);
      await second.reload();
      await expect(second).toHaveURL(/\/login(?:\?|$)/);
      expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`), "a revoked session writes no member").toHaveLength(0);
    });
    await signIn(second, owner);
    await second.goto(membersUrl(owner.organizationId));
    await expect(second.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
  } finally {
    await second.close();
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`);
  }
});

test("a pending member submission disables repeated input and stores exactly one member", async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const firstName = `Pending${randomUUID()}`;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  await addMemberControl(page).click();
  const dialog = page.getByRole("dialog", { name: "Add member" });
  await dialog.getByLabel("Site", { exact: true }).selectOption(JOURNEY_SITES.primary.id);
  await dialog.getByLabel("First name", { exact: true }).fill(firstName);
  await dialog.getByLabel("Last name", { exact: true }).fill("Pending");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let actions = 0;
  const routePattern = "**/dashboard/members?*";
  await page.route(routePattern, async route => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) {
      actions += 1;
      await held;
    }
    await route.continue();
  });
  try {
    await test.step("hold the real action in transit and inspect the pending state", async () => {
      await dialog.getByRole("button", { name: "Create member", exact: true }).click();
      await expect.poll(() => actions).toBe(1);
      await expect(dialog.getByRole("button", { name: "Saving…", exact: true })).toBeDisabled();
      await expect(dialog.getByLabel("First name", { exact: true })).toBeDisabled();
      await page.keyboard.press("Enter");
      expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`), "the held action has not written yet").toHaveLength(0);
    });
    await test.step("release the real backend write and verify exactly one persisted member", async () => {
      release();
      await expect(page).toHaveURL(/\/dashboard\/members\/[0-9a-f-]{36}/);
      await page.reload();
      await expect(page.getByRole("heading", { name: `${firstName} Pending`, exact: true })).toBeVisible();
      expect(actions, "only one Server Action was dispatched").toBe(1);
      expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`), "the real backend persisted exactly one member").toHaveLength(1);
    });
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`);
  }
});

test("Owner logout invalidates a second tab on its next protected request", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  const second = await context.newPage();
  try {
    await second.goto(membersUrl(owner.organizationId));
    await expect(second.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
    await signOut(page);
    await expect(page).toHaveURL(/\/$/);
    await test.step("the second tab cannot regain protected data after logout", async () => {
      await second.reload();
      await expect(second).toHaveURL(/\/login(?:\?|$)/);
      await expect(second.getByRole("heading", { name: "Members", exact: true })).toHaveCount(0);
      await expect(second.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    });
    await signIn(second, owner);
    await second.goto(membersUrl(owner.organizationId));
    await expect(second.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
  } finally {
    await second.close();
  }
});

test("Owner logout, protected history and re-entry keep organization scope", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const organizationId = owner.organizationId;
  await test.step("open the Owner member list", async () => {
    await signIn(page, owner);
    await page.goto(membersUrl(organizationId));
    await expect(page.getByRole("heading", { name: "Members", exact: true }), "the signed-in Owner sees the scoped member list").toBeVisible();
  });
  await test.step("log out and use Back against a protected page", async () => {
    await signOut(page);
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    await expect(page, "history navigation must return to the login boundary").toHaveURL(/\/login(?:\?|$)/);
    await expect(page.getByRole("button", { name: "Sign in", exact: true }), "logged-out history renders the login form").toBeVisible();
    await page.goto(membersUrl(organizationId));
    await expect(page, "direct protected navigation also requires sign-in").toHaveURL(/\/login(?:\?|$)/);
  });
  await test.step("sign in again and confirm the original organization", async () => {
    await signIn(page, owner);
    await page.goto(membersUrl(organizationId));
    await expect(page.getByRole("heading", { name: "Members", exact: true }), "re-entry restores an authorized positive page").toBeVisible();
    await expect(page, "re-entry preserves the original organization").toHaveURL(membersUrl(organizationId));
  });
});

test("Owner add-member dialog supports keyboard dismissal and return focus", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  const trigger = addMemberControl(page);
  const dialog = page.getByRole("dialog", { name: "Add member" });
  await test.step("open and traverse the narrow dialog using the keyboard", async () => {
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(dialog, "keyboard activation opens the member form").toBeVisible();
    await expect(dialog, "the dialog fits within the narrow viewport").toBeInViewport({ ratio: 1 });
    await expect(dialog.getByLabel("Site", { exact: true }), "initial focus reaches the first form field").toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("First name", { exact: true }), "Tab advances to first name").toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("Last name", { exact: true }), "Tab remains inside the form").toBeFocused();
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await cancel.focus();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close add member dialog", exact: true }), "Tab wraps from the final control inside the modal").toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(cancel, "reverse traversal stays trapped inside the modal").toBeFocused();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), {
      message: "the open dialog does not cause document-level horizontal overflow",
    }).toBeLessThanOrEqual(1);
  });
  await test.step("dismiss without saving and return focus", async () => {
    await page.keyboard.press("Escape");
    await expect(dialog, "Escape closes the modal").toBeHidden();
    await expect(trigger, "closing returns focus to the dialog trigger").toBeFocused();
  });
});
