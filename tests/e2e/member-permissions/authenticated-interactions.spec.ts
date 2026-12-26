import { spawn } from "node:child_process";
import { createServer, request as sendHttp } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test as baseTest, expect, type BrowserContext, type Frame } from "@playwright/test";
import { addMemberControl, expectSignedInAs, membersUrl, openAccountMenuAs, signIn, signOut } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_API_URL, LOCAL_WEB_URL, TRACE_PROXY_HEADER_ENABLED, SERVER_TIMINGS_ENABLED, journeyTemplatePort, observeServerTimings, pgProgram, startMemberAcceptanceHarness, type MemberAcceptanceHarness } from "./local-harness.ts";
import { FIXTURE_PASSWORD } from "./local-auth-server.ts";

const watchedPaths = {
  context: "/v1/me/context",
  onboarding: "/v1/me/onboarding",
  overview: "/dashboard-overview",
  announcements: "/announcements/count",
  announcementFeed: "/announcements",
  summary: "/payments/summary",
  ledger: "/payments/ledger-stream",
  deadlines: "/membership-deadlines",
  staff: "/staff",
};

type ApiTraffic = {
  count(path: string): number;
  responses: Map<string, { status: number; body: object | string; release?: Promise<void> }>;
  holdContext?: { received: () => void; release: Promise<void> };
  holdNextStaff?: { received: () => void; disconnected: () => void };
  holdLedgerRows?: { workspace: () => void; release: Promise<void>; truncate?: boolean };
  holdOverviewCash?: { deadlines: () => void; release: Promise<void>; finished?: () => void };
  holdOverviewExpired?: { expired: () => void; release: Promise<void>; finished?: () => void };
  requests: Map<string, number>;
  upstreamStatuses: Map<string, number[]>;
};

const test = baseTest.extend<{}, { traffic: ApiTraffic; acceptance: MemberAcceptanceHarness }>({
  baseURL: LOCAL_WEB_URL,
  traffic: [
    {
      requests: new Map(),
      responses: new Map(),
      upstreamStatuses: new Map(),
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
          const sendOverride = () => {
            if (outgoing.destroyed) return;
            const streamed = typeof override.body === "string";
            outgoing.writeHead(override.status, { "content-type": streamed ? "application/x-ndjson" : "application/json" });
            outgoing.end(streamed ? override.body : JSON.stringify(override.body));
          };
          if (override.release) void override.release.then(sendOverride);
          else sendOverride();
          return;
        }
        const upstream = sendHttp(target, { method: incoming.method, headers: incoming.headers }, (response) => {
          traffic.upstreamStatuses.set(path, [...(traffic.upstreamStatuses.get(path) ?? []), response.statusCode ?? 502]);
          const forward = () => {
            outgoing.writeHead(response.statusCode ?? 502, response.headers);
            outgoing.flushHeaders();
            response.pipe(outgoing);
          };
          const cashHold = path === watchedPaths.overview && response.statusCode === 200
            ? traffic.holdOverviewCash
            : undefined;
          const expiredHold = path === watchedPaths.overview && response.statusCode === 200 && !cashHold
            ? traffic.holdOverviewExpired
            : undefined;
          const overviewHold = cashHold
            ? {
              matches: (line: string) => isOverviewSectionLine(line, "summary"),
              reached: () => cashHold.deadlines(),
              release: cashHold.release,
              finished: cashHold.finished,
              clear: () => { delete traffic.holdOverviewCash; },
            }
            : expiredHold
              ? {
                matches: (line: string) => isOverviewSectionLine(line, "expired"),
                reached: () => expiredHold.expired(),
                release: expiredHold.release,
                finished: expiredHold.finished,
                clear: () => { delete traffic.holdOverviewExpired; },
              }
              : undefined;
          if (overviewHold) {
            overviewHold.clear();
            outgoing.writeHead(response.statusCode ?? 502, response.headers);
            void (async () => {
              let held = false;
              let pending = "";
              let tail = "";
              response.setEncoding("utf8");
              for await (const chunk of response) {
                pending += chunk;
                const lines = pending.split("\n");
                pending = lines.pop() ?? "";
                for (const line of lines) {
                  if (!line) continue;
                  if (!held && overviewHold.matches(line)) {
                    held = true;
                    overviewHold.reached();
                  }
                  if (held) tail += line + "\n";
                  else outgoing.write(line + "\n");
                }
              }
              if (pending) {
                if (!held && overviewHold.matches(pending)) {
                  held = true;
                  overviewHold.reached();
                }
                if (held) tail += pending;
                else outgoing.write(pending);
              }
              if (!held) overviewHold.reached();
              await overviewHold.release;
              if (outgoing.destroyed) return;
              outgoing.write(tail);
              outgoing.end();
            })().catch(() => outgoing.destroy()).finally(() => overviewHold.finished?.());
            return;
          }
          const holdRows = path === watchedPaths.ledger && response.statusCode === 200 ? traffic.holdLedgerRows : undefined;
          if (holdRows) {
            delete traffic.holdLedgerRows;
            outgoing.writeHead(response.statusCode ?? 502, response.headers);
            void (async () => {
              let first = true;
              let pending = "";
              response.setEncoding("utf8");
              for await (const chunk of response) {
                if (!first) {
                  outgoing.write(chunk);
                  continue;
                }
                pending += chunk;
                const end = pending.indexOf("\n");
                if (end < 0) continue;
                first = false;
                outgoing.write(pending.slice(0, end + 1));
                holdRows.workspace();
                await holdRows.release;
                if (outgoing.destroyed) return;
                if (holdRows.truncate) {
                  outgoing.end();
                  return;
                }
                outgoing.write(pending.slice(end + 1));
              }
              outgoing.end();
            })().catch(() => outgoing.destroy());
            return;
          }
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
        const acceptance = await startMemberAcceptanceHarness([
          "members.read",
          "members.create",
          "memberships.read",
          "memberships.create",
          "periods.read",
          "periods.generate",
          "plans.read",
          "payments.collect",
          "payments.summary.read",
        ], {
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

function isOverviewSectionLine(line: string, section: string): boolean {
  try {
    const value: unknown = JSON.parse(line);
    return Boolean(value && typeof value === "object" && section in value);
  } catch {
    return false;
  }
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

test("an open announcement bell refreshes from the feed and falls back to the count on failure", async ({ page, traffic }) => {
  const countPath = watchedPaths.announcements;
  const feedPath = watchedPaths.announcementFeed;
  const before = new Map(traffic.requests);
  traffic.responses.set(countPath, { status: 200, body: { total: 7, unread: 7, importantAnnouncement: null } });
  traffic.responses.set(feedPath, { status: 200, body: { total: 0, unread: 0, items: [], importantAnnouncement: null } });
  try {
    await signIn(page, JOURNEY_FIXTURES.owner);
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    expect(traffic.count(countPath)).toBe(before.get(countPath) ?? 0);
    expect(traffic.count(feedPath)).toBe(before.get(feedPath) ?? 0);
    await page.evaluate(() => window.dispatchEvent(new Event("gymtrack:announcements-changed")));
    const badge = page.getByRole("button", { name: "Notifications (7)", exact: true });
    await expect(badge).toBeVisible();
    expect(traffic.count(feedPath)).toBe(before.get(feedPath) ?? 0);
    await badge.click();
    await expect(page.getByText("Aucune annonce active.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    const afterOpen = traffic.count(feedPath);
    expect(afterOpen).toBe((before.get(feedPath) ?? 0) + 1);
    const countAfterOpen = traffic.count(countPath);
    expect(countAfterOpen - (before.get(countPath) ?? 0)).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event("gymtrack:announcements-changed")));
    await expect.poll(() => traffic.count(feedPath)).toBe(afterOpen + 1);
    await expect(page.getByText("Aucune annonce active.")).toBeVisible();
    expect(traffic.count(countPath)).toBe(countAfterOpen);

    traffic.responses.set(feedPath, { status: 503, body: { message: "Unavailable" } });
    traffic.responses.set(countPath, { status: 200, body: { total: 3, unread: 3, importantAnnouncement: null } });
    await page.evaluate(() => window.dispatchEvent(new Event("gymtrack:announcements-changed")));
    await expect(page.getByText("Notifications indisponibles.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Notifications (3)", exact: true })).toBeVisible();
    expect(traffic.count(countPath)).toBe(countAfterOpen + 1);

    traffic.responses.set(feedPath, { status: 409, body: { code: "ORGANIZATION_NOT_ACTIVE" } });
    const beforeDenial = traffic.count(feedPath);
    await page.evaluate(() => window.dispatchEvent(new Event("gymtrack:announcements-changed")));
    await expect.poll(() => traffic.count(feedPath)).toBe(beforeDenial + 1);
    await expect(page.getByRole("button", { name: /^Notifications/ })).toHaveCount(0);
    expect(traffic.count(countPath)).toBe(countAfterOpen + 1);
  } finally {
    traffic.responses.delete(countPath);
    traffic.responses.delete(feedPath);
  }
});

test("closing the announcement bell reuses a count request already in flight", async ({ page, traffic }) => {
  const countPath = watchedPaths.announcements;
  const feedPath = watchedPaths.announcementFeed;
  const before = new Map(traffic.requests);
  const countResponse = streamGate();
  const feedResponse = streamGate();
  traffic.responses.set(countPath, { status: 200, body: { total: 7, unread: 7, importantAnnouncement: null }, release: countResponse.promise });
  traffic.responses.set(feedPath, { status: 200, body: { total: 0, unread: 0, items: [], importantAnnouncement: null }, release: feedResponse.promise });
  try {
    await signIn(page, JOURNEY_FIXTURES.owner);
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    expect(traffic.count(countPath)).toBe(before.get(countPath) ?? 0);
    await page.evaluate(() => window.dispatchEvent(new Event("gymtrack:announcements-changed")));
    await expect.poll(() => traffic.count(countPath)).toBe((before.get(countPath) ?? 0) + 1);
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    const close = page.getByRole("button", { name: "Fermer", exact: true });
    await expect(close).toBeVisible();
    await close.click();
    countResponse.resolve();
    feedResponse.resolve();
    await expect(page.getByRole("button", { name: "Notifications (7)", exact: true })).toBeVisible();
    expect(traffic.count(countPath)).toBe((before.get(countPath) ?? 0) + 1);
  } finally {
    countResponse.resolve();
    feedResponse.resolve();
    traffic.responses.delete(countPath);
    traffic.responses.delete(feedPath);
  }
});

test("an announcement change hint from another tab refreshes the badge of every tab on the same browser", async ({ page, context, traffic }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const countPath = watchedPaths.announcements;
  const entryCounts = traffic.count(countPath);
  traffic.responses.set(countPath, { status: 200, body: { total: 7, unread: 7, importantAnnouncement: null } });
  const second = await context.newPage();
  try {
    await signIn(page, owner);
    await second.goto(membersUrl(owner.organizationId));
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    await expect(second.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();
    expect(traffic.count(countPath)).toBe(entryCounts);
    await page.evaluate(() => window.dispatchEvent(new Event("gymtrack:announcements-changed")));
    await second.evaluate(() => window.dispatchEvent(new Event("gymtrack:announcements-changed")));
    await expect(page.getByRole("button", { name: "Notifications (7)", exact: true })).toBeVisible();
    await expect(second.getByRole("button", { name: "Notifications (7)", exact: true })).toBeVisible();
    const before = traffic.count(countPath);
    traffic.responses.set(countPath, { status: 200, body: { total: 8, unread: 8, importantAnnouncement: null } });
    await page.evaluate(() => {
      const sender = new BroadcastChannel("gymtrack-announcement-hints");
      sender.postMessage({ type: "announcements.changed", organizationId: new URLSearchParams(location.search).get("organization"), sender: "other-tab" });
      sender.close();
    });
    await expect(second.getByRole("button", { name: "Notifications (8)", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Notifications (8)", exact: true })).toBeVisible();
    await expect.poll(() => traffic.count(countPath)).toBe(before + 2);
  } finally {
    traffic.responses.delete(countPath);
    await second.close();
  }
});

test("dashboard quick member search uses a same-document transition", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  const search = page.getByRole("searchbox", { name: "Rechercher un membre" });
  await expect(search).toBeVisible();
  await page.evaluate(() => { document.documentElement.dataset.documentProbe = "dashboard-search"; });
  await search.focus();
  await expect(search).toBeFocused();
  await search.fill("quick-search-probe");
  await search.press("Enter");
  await expect(page.getByLabel("Rechercher des membres", { exact: true })).toHaveValue("quick-search-probe");
  expect(new URL(page.url()).searchParams.get("organization")).toBe(owner.organizationId);
  await expect(page.locator("html")).toHaveAttribute("data-document-probe", "dashboard-search");
});

test("login waits for hydration, announces progress, and loads the dashboard once with its seeded announcement badge", async ({ page, traffic }) => {
  const dashboardRequests: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/dashboard" && request.isNavigationRequest()) dashboardRequests.push(url.search);
  });
  let releaseScripts!: () => void;
  const scripts = new Promise<void>(resolve => { releaseScripts = resolve; });
  let releaseProvider!: () => void;
  const provider = new Promise<void>(resolve => { releaseProvider = resolve; });
  await page.addInitScript(() => {
    if (location.pathname !== "/login") return;
    new MutationObserver(() => {
      const status = document.querySelector('p[role="status"][aria-live="polite"]');
      if (status?.textContent === "Ouverture de votre espace…") {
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
    const email = page.getByLabel("E-mail", { exact: true });
    const password = page.getByLabel("Mot de passe", { exact: true });
    const submit = page.getByRole("button", { name: "Se connecter", exact: true });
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
    const progress = page.getByRole("status").filter({ hasText: /Connexion…|Ouverture de votre espace/ });
    await expect(progress).toHaveText("Connexion…");
    await expect(email).toBeDisabled();
    await expect(password).toBeDisabled();
    releaseProvider();
    await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.search === `?organization=${JOURNEY_FIXTURES.owner.organizationId}`);
    expect(await page.evaluate(() => sessionStorage.getItem("observed-login-handoff"))).toBe("Ouverture de votre espace…");
    await expect(page.getByRole("link", { name: "Ouvrir la caisse" })).toBeVisible();
    for (const title of ["Paiements en retard", "Abonnements bientôt expirés", "Abonnements expirés"]) {
      await expect(page.getByRole("region", { name: title, exact: true })
        .getByRole("link", { name: "Voir tout" })).toBeVisible();
    }
    const loginRequests = Object.fromEntries(
      [...traffic.requests]
        .map(([path, count]) => [path, count - (before.get(path) ?? 0)] as const)
        .filter(([, count]) => count > 0),
    );
    expect(loginRequests).toEqual({
      [watchedPaths.overview]: 1,
    });
    expect(dashboardRequests, "canonicalizing the address adds no second dashboard document").toEqual(["?entry=login"]);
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
  await page.addInitScript(() => {
    const record = () => {
      if (document.querySelector('section[aria-label="Résumé de la caisse"][aria-busy="true"]')) {
        sessionStorage.setItem("observed-cash-busy", "true");
      }
    };
    new MutationObserver(record).observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-busy"],
    });
    record();
  });
  try {
    lock.stdin.write("BEGIN; LOCK TABLE app.dashboard_cash_daily IN ACCESS EXCLUSIVE MODE; SELECT 1;\n");
    await Promise.race([
      once(lock.stdout, "data"),
      closed.then(() => { throw new Error("Could not acquire the disposable dashboard cash lock"); }),
    ]);

    await signIn(page, JOURNEY_FIXTURES.owner);
    await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === JOURNEY_FIXTURES.owner.organizationId);
    await expect(page.getByRole("link", { name: "Nouveau membre et encaissement" })).toBeVisible();
    await expect(page.getByLabel("Rechercher un membre")).toBeVisible();
    for (const title of ["Paiements en retard", "Abonnements bientôt expirés", "Abonnements expirés"]) {
      const deadline = page.getByRole("region", { name: title, exact: true });
      await expect(deadline.getByRole("link", { name: "Voir tout" })).toBeVisible();
      await expect(deadline.getByText(/temporairement indisponible/)).toHaveCount(0);
    }
    expect(traffic.count(watchedPaths.context) - contextBefore).toBe(0);
    expect(traffic.count(watchedPaths.overview) - overviewBefore).toBe(1);
    const cash = page.getByRole("region", { name: "Résumé de la caisse" });
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("observed-cash-busy"))).toBe("true");
    await expect(cash.getByRole("status")).toHaveText("Cette liste est temporairement indisponible. Réessayez depuis le tableau de bord.");
    await expect(cash).not.toHaveAttribute("aria-busy", "true");
  } finally {
    lock.stdin.end("ROLLBACK;\n");
    await closed;
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ouvrir la caisse" })).toBeVisible();
});

test("dashboard delayed cash sidebar return keeps keyboard search focus, stable geometry and deadline order after release", async ({ page, traffic }, testInfo) => {
  const owner = JOURNEY_FIXTURES.owner;
  const dashboardDocuments: string[] = [];
  const onRequest = (request: import("@playwright/test").Request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      const url = new URL(request.url());
      if (url.pathname === "/dashboard") dashboardDocuments.push(url.search);
    }
  };
  page.on("request", onRequest);
  let hold: ReturnType<typeof holdDashboardCash> | undefined;
  let collectingOverviewRequest = false;
  const overviewRequestIds = new Set<string>();
  const pendingTraces = new Set<Promise<void>>();
  const onResponse = (response: import("@playwright/test").Response) => {
    if (!collectingOverviewRequest || !response.url().startsWith(LOCAL_WEB_URL)) return;
    if (new URL(response.url()).pathname !== "/dashboard") return;
    const task = response.headerValue("x-gymtrack-web-id").then((requestId) => {
      if (requestId && /^[a-f0-9-]{36}$/.test(requestId)) overviewRequestIds.add(requestId);
    }).catch(() => undefined).finally(() => pendingTraces.delete(task));
    pendingTraces.add(task);
  };
  page.on("response", onResponse);
  const timingRecords: Array<Record<string, unknown>> = [];
  const stopServerTimings = observeServerTimings((record) => {
    timingRecords.push(record);
  });
  try {
    await signInWithLoadedDashboard(page);
    collectingOverviewRequest = true;
    const documentsBefore = dashboardDocuments.length;
    const delayed = await visitDelayedDashboardViaSidebar(page, traffic);
    collectingOverviewRequest = false;
    hold = delayed.hold;
    const cash = page.getByRole("region", { name: "Résumé de la caisse" });
    const search = page.getByRole("searchbox", { name: "Rechercher un membre" });
    await expect(search).toBeVisible();
    await search.focus();
    await expect(search).toBeFocused();
    await page.keyboard.type("streaming-search-probe");
    await expect(search).toHaveValue("streaming-search-probe");
    await expect(search).toBeFocused();
    const primary = page.getByRole("link", { name: "Nouveau membre et encaissement", exact: true });
    await expect(primary).toBeVisible();
    await expect(primary).toBeEnabled();
    await expect(primary).toHaveAttribute("href", `/dashboard/members/register?organization=${owner.organizationId}`);
    expect(traffic.count(watchedPaths.overview) - delayed.overviewBefore, "the dashboard opens one overview").toBe(1);
    expect(dashboardDocuments.length - documentsBefore, "sidebar return keeps the document").toBe(0);
    const before = await dashboardGeometry(page);
    expect(before.cashAroundLists, "pending cash totals precede the deadline previews and cash details follow them").toBe(true);
    expect(before.searchBeforeLists, "member search precedes the deadline previews").toBe(true);
    expect(before.listsBeforeShortcutsAndAccess, "shortcuts and Your access follow the cash section").toBe(true);

    hold.release();
    await expect(cash).not.toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("link", { name: "Ouvrir la caisse" })).toBeVisible();
    const after = await dashboardGeometry(page);
    expect(after.cashAroundLists, "deadline previews remain between the cash totals and the cash details").toBe(true);
    expect(after.searchBeforeLists, "member search still precedes the deadline previews").toBe(true);
    expect(after.listsBeforeShortcutsAndAccess, "shortcuts and Your access still follow the cash section").toBe(true);
    assertStableDashboardGeometry(before, after);
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("streaming-search-probe");
    expect(traffic.count(watchedPaths.overview) - delayed.overviewBefore, "releasing cash opens no second overview").toBe(1);
    expect(dashboardDocuments.length - documentsBefore, "releasing cash adds no second document").toBe(0);
    const access = page.locator("details").filter({ has: page.locator("summary", { hasText: "Votre accès" }) });
    await expect(access, "Your access starts closed").not.toHaveAttribute("open", "");
    await access.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(access, "Your access opens from the keyboard").toHaveAttribute("open", "");
    await expect(access.getByRole("heading", { name: "Sites", exact: true })).toBeVisible();
    await expect(access.getByRole("heading", { name: "Organisation et accès", exact: true })).toBeVisible();
    const rawMarks = await page.evaluate(() => {
      const target = window as unknown as {
        __dashboardMarks?: {
          clickAt: number | null;
          firstMutationAt: number | null;
          pendingIndicatorAt: number | null;
          nextFrameAt: number | null;
          deadlinesAt: number | null;
          searchReadyAt: number | null;
          searchFocusAt: number | null;
          searchInputAt: number | null;
          cashPendingAt: number | null;
          completeAt: number | null;
        };
      };
      return target.__dashboardMarks ?? null;
    });
    await Promise.all(pendingTraces);
    page.off("response", onResponse);
    const delta = (end: number | null) => {
      if (rawMarks?.clickAt === null || rawMarks?.clickAt === undefined || end === null) return null;
      return Math.round((end - rawMarks.clickAt) * 10) / 10;
    };
    const timing = rawMarks === null ? null : {
      clickToPendingIndicatorMs: delta(rawMarks.pendingIndicatorAt),
      clickToFirstMutationMs: delta(rawMarks.firstMutationAt),
      clickToNextFrameMs: delta(rawMarks.nextFrameAt),
      clickToDeadlinesMs: delta(rawMarks.deadlinesAt),
      clickToSearchReadyMs: delta(rawMarks.searchReadyAt),
      clickToSearchFocusMs: delta(rawMarks.searchFocusAt),
      clickToSearchInputMs: delta(rawMarks.searchInputAt),
      clickToCashPendingMs: delta(rawMarks.cashPendingAt),
      clickToCompleteMs: delta(rawMarks.completeAt),
    };
    expect(timing, "dashboard browser timing marks").not.toBeNull();
    const clickFeedbackMs = timing!.clickToPendingIndicatorMs ?? timing!.clickToFirstMutationMs;
    expect(clickFeedbackMs, "click feedback mark").not.toBeNull();
    expect(clickFeedbackMs!).toBeLessThanOrEqual(100);
    expect(timing!.clickToSearchReadyMs, "search usable mark").not.toBeNull();
    expect(timing!.clickToSearchReadyMs!).toBeLessThanOrEqual(500);
    const correlatedTrace = () => {
      for (const requestId of overviewRequestIds) {
        const webCall = timingRecords.find((record) =>
          record.event === "gymtrack.web.api.headers"
          && record.requestId === requestId
          && record.caller === "web.dashboard"
          && record.status === 200
          && record.outcome === "ok"
          && typeof record.traceId === "string"
          && /^[a-f0-9]{32}$/.test(record.traceId)
          && typeof record.spanId === "string"
          && /^[a-f0-9]{16}$/.test(record.spanId));
        if (!webCall || typeof webCall.traceId !== "string" || typeof webCall.spanId !== "string") continue;
        const traceId = webCall.traceId;
        const spanId = webCall.spanId;
        const streamed = timingRecords.some((record) =>
          record.event === "gymtrack.web.api.stream"
          && record.requestId === requestId
          && record.traceId === traceId
          && record.spanId === spanId
          && record.outcome === "ok");
        const apiSpan = timingRecords.some((record) =>
          record.event === "gymtrack.journey.http"
          && record.traceId === traceId
          && record.parentId === spanId);
        const completed = timingRecords.some((record) =>
          record.event === "http.server.request.completed"
          && record.route === "/dashboard-overview"
          && record.method === "GET"
          && record.caller === "web.dashboard"
          && record.trace_id === traceId);
        if (streamed && apiSpan && completed) return { requestId, traceId, spanId };
      }
      return undefined;
    };
    if (TRACE_PROXY_HEADER_ENABLED) {
      expect(overviewRequestIds.size, "delayed overview response exposes the signed-proxy request header").toBeGreaterThan(0);
    }
    if (SERVER_TIMINGS_ENABLED) {
      await expect.poll(() => correlatedTrace() !== undefined, {
        timeout: 10_000,
        message: "delayed overview request correlates its signed-proxy request ID with the API trace",
      }).toBe(true);
    }
    const traceCorrelation = correlatedTrace();
    if (SERVER_TIMINGS_ENABLED) {
      expect(traceCorrelation).toEqual({
        requestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
        traceId: expect.stringMatching(/^[a-f0-9]{32}$/),
        spanId: expect.stringMatching(/^[a-f0-9]{16}$/),
      });
    }
    await testInfo.attach("dashboard-delayed-cash-marks.json", {
      body: JSON.stringify({
        project: testInfo.project.name,
        overviewCalls: traffic.count(watchedPaths.overview) - delayed.overviewBefore,
        dashboardDocuments: dashboardDocuments.slice(documentsBefore),
        timing,
        rawMarks,
        overviewRequestIds: [...overviewRequestIds].sort(),
        traceCorrelation: traceCorrelation ?? null,
        before,
        after,
      }, null, 2),
      contentType: "application/json",
    });
  } finally {
    hold?.release();
    delete traffic.holdOverviewCash;
    stopServerTimings();
    page.off("request", onRequest);
    page.off("response", onResponse);
  }
});

test("dashboard slow expired preview keeps upcoming, search and actions usable until release", async ({ page, traffic }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signInWithLoadedDashboard(page);
  await page.goto(membersUrl(owner.organizationId));
  await expect(page.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
  const overviewBefore = traffic.count(watchedPaths.overview);
  const hold = holdDashboardExpired(traffic);
  try {
    await followDashboardNavigation(page, "Tableau de bord");
    await hold.expired;
    await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === owner.organizationId);
    const upcoming = page.getByRole("region", { name: "Abonnements bientôt expirés", exact: true });
    const expired = page.getByRole("region", { name: "Abonnements expirés", exact: true });
    const cash = page.getByRole("region", { name: "Résumé de la caisse" });
    await expect(page.getByRole("heading", { level: 1, name: owner.organizationName! })).toBeVisible();
    await expect(upcoming.getByRole("link", { name: "Voir tout" })).toBeVisible();
    await expect(expired).toHaveAttribute("aria-busy", "true");
    await expect(cash).toHaveAttribute("aria-busy", "true");
    await expect(cash.getByRole("status")).toHaveText("Chargement du résumé de la caisse");
    expect(traffic.count(watchedPaths.overview) - overviewBefore, "slow expired preview opens one overview").toBe(1);

    const search = page.getByRole("searchbox", { name: "Rechercher un membre" });
    await expect(search).toBeVisible();
    await search.focus();
    await expect(search).toBeFocused();
    await page.keyboard.type("slow-expired-probe");
    await expect(search).toHaveValue("slow-expired-probe");
    await expect(search).toBeFocused();
    const action = page.getByRole("link", { name: "Nouveau membre et encaissement", exact: true });
    await expect(action).toBeVisible();
    await expect(action).toBeEnabled();
    await expect(action).toHaveAttribute("href", `/dashboard/members/register?organization=${owner.organizationId}`);
    const before = await dashboardGeometry(page);
    expect(before.expiredPending, "expired preview is still pending before release").toBe(true);
    expect(before.upcomingBeforeExpired, "upcoming preview precedes the pending expired preview").toBe(true);
    expect(before.cashAroundLists, "pending cash totals precede the pending expired preview").toBe(true);

    hold.release();
    await hold.finished;
    await expect(expired.getByRole("link", { name: "Voir tout" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Ouvrir la caisse" })).toBeVisible();
    const after = await dashboardGeometry(page);
    expect(after.expiredPending, "expired preview settled after release").toBe(false);
    expect(after.upcomingBeforeExpired, "upcoming preview remains before released expired preview").toBe(true);
    expect(after.cashAroundLists, "slow expired release keeps the deadline previews between the cash sections").toBe(true);
    assertStableDashboardGeometry(before, after);
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("slow-expired-probe");
    expect(traffic.count(watchedPaths.overview) - overviewBefore, "slow expired release opens no second overview").toBe(1);
  } finally {
    hold.release();
    delete traffic.holdOverviewExpired;
  }
});

test("dashboard delayed cash registration action navigates before cash resolves", async ({ page, traffic }) => {
  const owner = JOURNEY_FIXTURES.owner;
  let hold: ReturnType<typeof holdDashboardCash> | undefined;
  try {
    await signInWithLoadedDashboard(page);
    const delayed = await visitDelayedDashboardViaSidebar(page, traffic);
    hold = delayed.hold;
    await page.getByRole("link", { name: "Nouveau membre et encaissement", exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === "/dashboard/members/register" && url.searchParams.get("organization") === owner.organizationId);
    await expect(page.getByRole("heading", { name: "Nouveau membre et encaissement", exact: true })).toBeVisible();
    expect(traffic.count(watchedPaths.overview) - delayed.overviewBefore, "the action opens no second overview").toBe(1);
  } finally {
    hold?.release();
    delete traffic.holdOverviewCash;
  }
});

test("dashboard delayed cash refresh keeps one overview and deadline previews below the cash totals", async ({ page, traffic }) => {
  const dashboardDocuments: string[] = [];
  const onRequest = (request: import("@playwright/test").Request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      const url = new URL(request.url());
      if (url.pathname === "/dashboard") dashboardDocuments.push(url.search);
    }
  };
  page.on("request", onRequest);
  let hold: ReturnType<typeof holdDashboardCash> | undefined;
  try {
    await signInWithLoadedDashboard(page);
    const overviewBefore = traffic.count(watchedPaths.overview);
    const documentsBefore = dashboardDocuments.length;
    hold = holdDashboardCash(traffic);
    await page.reload({ waitUntil: "commit" });
    await hold.deadlines;
    await expect.poll(() => page.evaluate(() => {
      const expiring = document.querySelector('section[aria-labelledby="expiring-deadlines-heading"]');
      const expired = document.querySelector('section[aria-labelledby="expired-deadlines-heading"]');
      const cash = document.querySelector('section[aria-label="Résumé de la caisse"]');
      return Boolean(
        document.querySelector("#dashboard-heading") &&
        document.querySelector("#dashboard-member-search") &&
        expiring?.querySelector("a") &&
        expired?.querySelector("a") &&
        cash?.getAttribute("aria-busy") === "true" &&
        cash.compareDocumentPosition(expiring) & Node.DOCUMENT_POSITION_FOLLOWING &&
        expiring.getBoundingClientRect().top + 1 >= cash.getBoundingClientRect().bottom,
      );
    }), { message: "refresh shows deadline previews below pending cash totals" }).toBe(true);
    expect(traffic.count(watchedPaths.overview) - overviewBefore, "refresh opens one overview").toBe(1);
    expect(dashboardDocuments.length - documentsBefore, "refresh replaces one dashboard document").toBe(1);
    hold.release();
    await expect(page.getByRole("link", { name: "Ouvrir la caisse" })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Rechercher un membre" })).toBeVisible();
    expect(traffic.count(watchedPaths.overview) - overviewBefore, "refresh release opens no second overview").toBe(1);
    expect(dashboardDocuments.length - documentsBefore, "refresh release adds no second document").toBe(1);
  } finally {
    hold?.release();
    delete traffic.holdOverviewCash;
    page.off("request", onRequest);
  }
});

test("dashboard delayed cash logout revocation hides protected content before navigation", async ({ page, context, traffic }) => {
  const owner = JOURNEY_FIXTURES.owner;
  let hold: ReturnType<typeof holdDashboardCash> | undefined;
  try {
    await signInWithLoadedDashboard(page);
    const delayed = await visitDelayedDashboardViaSidebar(page, traffic);
    hold = delayed.hold;
    await openAccountMenuAs(page, owner.email);
    const other = await logoutInOtherTab(context);
    try {
      await expect(page).toHaveURL(/\/login(?:\?|$)/);
      await expectNoOwnerDashboard(page);
      await expect(page.getByLabel("Rechercher un membre")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Nouveau membre et encaissement", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Se connecter", exact: true })).toBeVisible();
    } finally {
      await other.close();
    }
  } finally {
    hold?.release();
    delete traffic.holdOverviewCash;
  }
});

test("dashboard organization switch replaces the previous organization with one overview", async ({ page, traffic }) => {
  const multi = JOURNEY_FIXTURES.multiOrganization;
  await signIn(page, multi);
  await expect(page).toHaveURL(url => url.pathname === "/select-organization" || url.pathname === "/dashboard");
  if (new URL(page.url()).pathname === "/select-organization") {
    await page.getByRole("link", { name: multi.organizationName! }).click();
  }
  await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === multi.organizationId);
  await expect(page.getByRole("heading", { level: 1, name: multi.organizationName! })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Rechercher un membre" })).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-gymtrack-session-stale", "true");

  await page.getByRole("button", { name: "Menu du compte", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Changer d’organisation/ }).click();
  await expect(page).toHaveURL(url => url.pathname === "/select-organization");
  const overviewBeforeSwitch = traffic.count(watchedPaths.overview);
  await page.getByRole("link", { name: multi.secondaryOrganizationName! }).click();
  await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === multi.secondaryOrganizationId);
  await expect(page.getByRole("heading", { level: 1, name: multi.secondaryOrganizationName! })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: multi.organizationName! })).toHaveCount(0);
  await expect(page.getByText(multi.organizationName!, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Rechercher un membre" })).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-gymtrack-session-stale", "true");
  expect(traffic.count(watchedPaths.overview) - overviewBeforeSwitch, "the switched dashboard opens one overview").toBe(1);
});

test("dashboard delayed cash multi-organization cashier switch drops held previous tenant response", async ({ page, traffic }, testInfo) => {
  const multi = JOURNEY_FIXTURES.multiOrganizationCashier;
  const primary = { organizationId: multi.organizationId, name: multi.organizationName!, siteName: multi.siteName! };
  const secondary = {
    organizationId: multi.secondaryOrganizationId!,
    name: multi.secondaryOrganizationName!,
    siteName: multi.secondarySiteName!,
  };
  const dashboardDocuments: string[] = [];
  const onRequest = (request: import("@playwright/test").Request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      const url = new URL(request.url());
      if (url.pathname === "/dashboard") dashboardDocuments.push(url.search);
    }
  };
  page.on("request", onRequest);
  let hold: ReturnType<typeof holdDashboardCash> | undefined;
  try {
    await signIn(page, multi);
    await expect(page).toHaveURL(url => url.pathname === "/select-organization" || url.pathname === "/dashboard");
    if (new URL(page.url()).pathname === "/select-organization") {
      await page.getByRole("link", { name: primary.name }).click();
    }
    await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === primary.organizationId);
    await expect(page.getByRole("heading", { level: 1, name: primary.name })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Rechercher un membre" })).toBeVisible();
    const delayed = await visitDelayedDashboardViaSidebar(page, traffic, multi);
    hold = delayed.hold;
    const primarySearch = page.getByRole("searchbox", { name: "Rechercher un membre" });
    await expect(primarySearch).toBeVisible();
    await primarySearch.focus();
    await expect(primarySearch).toBeFocused();
    await page.keyboard.type("primary-search-probe");
    await expect(primarySearch).toHaveValue("primary-search-probe");
    await expect(primarySearch).toBeFocused();
    const primaryAction = page.getByRole("link", { name: "Nouveau membre et encaissement", exact: true });
    await expect(primaryAction).toBeVisible();
    await expect(primaryAction).toBeEnabled();
    await expect(primaryAction).toHaveAttribute("href", `/dashboard/members/register?organization=${primary.organizationId}`);
    expect(traffic.count(watchedPaths.overview) - delayed.overviewBefore, "primary delayed dashboard opens one overview").toBe(1);

    const documentsBeforeSwitch = dashboardDocuments.length;
    await page.getByRole("button", { name: "Menu du compte", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Changer d’organisation/ }).click();
    await expect(page).toHaveURL(url => url.pathname === "/select-organization");
    const overviewBeforeSecondary = traffic.count(watchedPaths.overview);
    await page.getByRole("link", { name: secondary.name }).click();
    await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === secondary.organizationId);
    await expect(page.getByRole("heading", { level: 1, name: secondary.name })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Rechercher un membre" })).toBeVisible();
    await expectDashboardDeadlinesVisible(page);
    await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Résumé de la caisse" })).not.toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("heading", { level: 1, name: primary.name })).toHaveCount(0);
    await expect(page.getByText(primary.name, { exact: true })).toHaveCount(0);
    await expect(page.getByText(primary.siteName, { exact: true })).toHaveCount(0);
    expect(await page.locator(`a[href*="organization=${primary.organizationId}"]`).count(), "no links remain scoped to the previous organization").toBe(0);
    expect(dashboardDocuments.length, "organization switch adds no dashboard document").toBe(documentsBeforeSwitch);
    expect(traffic.count(watchedPaths.overview) - overviewBeforeSecondary, "secondary organization opens one overview").toBe(1);

    const secondarySearch = page.getByRole("searchbox", { name: "Rechercher un membre" });
    await expect(secondarySearch).toHaveValue("");
    await secondarySearch.focus();
    await expect(secondarySearch).toBeFocused();
    await page.keyboard.type("secondary-search-probe");
    await expect(secondarySearch).toHaveValue("secondary-search-probe");
    await expect(secondarySearch).toBeFocused();
    const secondaryAction = page.getByRole("link", { name: "Nouveau membre et encaissement", exact: true });
    await expect(secondaryAction).toBeVisible();
    await expect(secondaryAction).toBeEnabled();
    await expect(secondaryAction).toHaveAttribute("href", `/dashboard/members/register?organization=${secondary.organizationId}`);
    const beforeRelease = await dashboardGeometry(page);

    hold.release();
    await hold.finished;
    await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === secondary.organizationId);
    await expect(page.getByRole("heading", { level: 1, name: secondary.name })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: primary.name })).toHaveCount(0);
    await expect(page.getByText(primary.name, { exact: true })).toHaveCount(0);
    await expect(page.getByText(primary.siteName, { exact: true })).toHaveCount(0);
    await expect(secondarySearch).toBeFocused();
    await expect(secondarySearch).toHaveValue("secondary-search-probe");
    await expect(secondaryAction).toHaveAttribute("href", `/dashboard/members/register?organization=${secondary.organizationId}`);
    const afterRelease = await dashboardGeometry(page);
    assertStableDashboardGeometry(beforeRelease, afterRelease);
    expect(traffic.count(watchedPaths.overview) - overviewBeforeSecondary, "releasing old tenant response opens no duplicate overview").toBe(1);
    expect(dashboardDocuments.length, "releasing old tenant response adds no dashboard document").toBe(documentsBeforeSwitch);
    await testInfo.attach("dashboard-multi-org-switch-marks.json", {
      body: JSON.stringify({
        project: testInfo.project.name,
        primary,
        secondary,
        overviewCalls: {
          primaryDelayed: 1,
          secondary: traffic.count(watchedPaths.overview) - overviewBeforeSecondary,
        },
        dashboardDocuments,
        primarySearch: "primary-search-probe",
        secondarySearch: "secondary-search-probe",
        beforeRelease,
        afterRelease,
      }, null, 2),
      contentType: "application/json",
    });
  } finally {
    hold?.release();
    delete traffic.holdOverviewCash;
    page.off("request", onRequest);
  }
});

test("direct login during an overview outage keeps workspace access closed without a context retry", async ({ page, traffic }) => {
  const contextBefore = traffic.count(watchedPaths.context);
  const onboardingBefore = traffic.count(watchedPaths.onboarding);
  const overviewBefore = traffic.count(watchedPaths.overview);
  const widgets = [watchedPaths.summary, watchedPaths.ledger, watchedPaths.deadlines, watchedPaths.announcements];
  const widgetCounts = widgets.map(path => traffic.count(path));
  traffic.responses.set(watchedPaths.overview, { status: 503, body: { code: "SERVICE_UNAVAILABLE" } });
  try {
    await page.goto("/login");
    await page.getByLabel("E-mail", { exact: true }).fill(JOURNEY_FIXTURES.owner.email);
    await page.getByLabel("Mot de passe", { exact: true }).fill(FIXTURE_PASSWORD);
    await page.getByRole("button", { name: "Se connecter", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Tableau de bord temporairement indisponible" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Accueil" })).toHaveCount(0);
    expect(traffic.count(watchedPaths.overview) - overviewBefore, "the authoritative bootstrap is tried once").toBe(1);
    expect(traffic.count(watchedPaths.context) - contextBefore, "an outage never falls back to a context read").toBe(0);
    expect(traffic.count(watchedPaths.onboarding) - onboardingBefore, "the outage verifies onboarding once").toBe(1);
    expect(widgets.map(path => traffic.count(path))).toEqual(widgetCounts);
    expect(new URL(page.url()).searchParams.has("organization"), "an unverified entry is never canonicalized").toBe(false);
  } finally {
    traffic.responses.delete(watchedPaths.overview);
  }
});

test("a context-only outage keeps workspace access closed", async ({ page, traffic }) => {
  await signIn(page, JOURNEY_FIXTURES.owner);
  await expect(page).toHaveURL(url => url.pathname === "/dashboard");
  const onboardingBefore = traffic.count(watchedPaths.onboarding);
  traffic.responses.set(watchedPaths.context, { status: 503, body: { code: "SERVICE_UNAVAILABLE" } });
  try {
    await page.goto("/start");
    await expect(page.getByRole("heading", { name: "Nous n’avons pas pu charger vos espaces" })).toBeVisible();
    await expect(page).toHaveURL(/\/start$/);
    expect(traffic.count(watchedPaths.onboarding)).toBeGreaterThan(onboardingBefore);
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
  test(`${role} dashboard dispatches no revenue requests and the ledger never renders revenue`, async ({ page, traffic }) => {
    const summaryBefore = traffic.count(watchedPaths.summary);
    const overviewBefore = traffic.count(watchedPaths.overview);
    const ledgerBefore = traffic.count(watchedPaths.ledger);
    const ledgerStatusesBefore = traffic.upstreamStatuses.get(watchedPaths.ledger)?.length ?? 0;
    if (role === "denied") {
      traffic.responses.set(watchedPaths.overview, { status: 403, body: { code: "FORBIDDEN" } });
      traffic.responses.set(watchedPaths.context, { status: 403, body: { code: "FORBIDDEN" } });
    }
    if (role === "credential-gated") {
      traffic.responses.set(watchedPaths.overview, { status: 403, body: { code: "CREDENTIAL_REVOKED" } });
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
        await expect(page.getByRole("heading", { name: "Accès révoqué" })).toBeVisible();
      }
      else {
        await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === fixture.organizationId);
        await expect(page.getByRole("heading", { name: "Accueil" })).toBeVisible();
        await expect(page.getByRole("region", { name: "Résumé de la caisse" })).toHaveCount(0);
        if (role === "Manager") {
          await expect(page.getByRole("region", { name: "Abonnements bientôt expirés", exact: true })
            .getByRole("link", { name: "Voir tout" })).toBeVisible();
        }
      }
      expect(traffic.count(watchedPaths.overview) - overviewBefore, "direct login asks the overview once for its entry").toBe(1);
      if (role === "denied") traffic.responses.set(watchedPaths.ledger, { status: 403, body: { code: "FORBIDDEN" } });
      if (role === "credential-gated") traffic.responses.set(watchedPaths.ledger, { status: 403, body: { code: "CREDENTIAL_REVOKED" } });
      await page.goto(`/dashboard/payments?organization=${fixture.organizationId}`);
      if (role !== "credential-gated") await expect(page.getByRole("heading", { name: "Accès refusé" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Caisse", exact: true })).toBeHidden();
      await expect(page.getByRole("table")).toHaveCount(0);
      expect(traffic.count(watchedPaths.summary)).toBe(summaryBefore);
      expect(traffic.count(watchedPaths.ledger) - ledgerBefore, "the ledger read carries its own Owner check").toBeLessThanOrEqual(1);
      expect(
        (traffic.upstreamStatuses.get(watchedPaths.ledger) ?? []).slice(ledgerStatusesBefore).filter(status => status !== 403),
        "the API refuses the Owner-only ledger view before reading a payment",
      ).toEqual([]);
    } finally {
      traffic.responses.delete(watchedPaths.overview);
      traffic.responses.delete(watchedPaths.context);
      traffic.responses.delete(watchedPaths.onboarding);
      traffic.responses.delete(watchedPaths.ledger);
    }
  });
}

test("Owner dashboard isolates a failed cash widget and the ledger still loads", async ({ page, request, traffic, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const healthy = await request.get(`${LOCAL_API_URL}/dashboard-overview`, {
    headers: { Authorization: `Bearer ${acceptance.auth.tokenFor(owner)}`, "X-Organization-Id": owner.organizationId },
  });
  const [workspaceLine] = (await healthy.text()).split("\n");
  expect(JSON.parse(workspaceLine!)).toHaveProperty("workspace");
  await signIn(page, owner);
  await expect(page.getByRole("link", { name: "Ouvrir la caisse" })).toBeVisible();
  const overviewBefore = traffic.count(watchedPaths.overview);
  const ledgerBefore = traffic.count(watchedPaths.ledger);
  const deadlinePage = { items: [], hasMore: false };
  traffic.responses.set(watchedPaths.overview, {
    status: 200,
    body: [workspaceLine, JSON.stringify({ upcoming: deadlinePage }), JSON.stringify({ expired: deadlinePage }), JSON.stringify({ overdue: deadlinePage }), JSON.stringify({ summary: null }), ""].join("\n"),
  });
  try {
    await page.goto("/dashboard");
    await expect(page.getByRole("region", { name: "Résumé de la caisse" }).getByRole("status"))
      .toContainText("temporairement indisponible");
    expect(traffic.count(watchedPaths.overview)).toBe(overviewBefore + 1);
    const overdue = page.getByRole("region", { name: "Paiements en retard", exact: true });
    await expect(overdue.getByText("Aucun paiement en retard.", { exact: true })).toBeVisible();
    await expect(overdue.getByRole("link", { name: "Voir tout : paiements en retard", exact: true }))
      .toHaveAttribute("href", `/dashboard/deadlines?organization=${owner.organizationId}&view=overdue`);
    for (const title of ["Paiements en retard", "Abonnements bientôt expirés", "Abonnements expirés"]) {
      const sibling = page.getByRole("region", { name: title, exact: true });
      await expect(sibling.getByRole("link", { name: "Voir tout" })).toBeVisible();
      await expect(sibling.getByText(/temporairement indisponible/)).toHaveCount(0);
    }
    await page.getByLabel("Rechercher un membre").fill("nobodymatches");
    await page.getByRole("button", { name: "Rechercher", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Aucun membre ne correspond" })).toBeVisible();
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

function streamGate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function holdDashboardCash(traffic: ApiTraffic) {
  const deadlines = streamGate();
  const release = streamGate();
  const finished = streamGate();
  traffic.holdOverviewCash = {
    deadlines: () => deadlines.resolve(),
    release: release.promise,
    finished: () => finished.resolve(),
  };
  return {
    deadlines: deadlines.promise,
    release: () => release.resolve(),
    finished: finished.promise,
  };
}

function holdDashboardExpired(traffic: ApiTraffic) {
  const expired = streamGate();
  const release = streamGate();
  const finished = streamGate();
  traffic.holdOverviewExpired = {
    expired: () => expired.resolve(),
    release: release.promise,
    finished: () => finished.resolve(),
  };
  return {
    expired: expired.promise,
    release: () => release.resolve(),
    finished: finished.promise,
  };
}

async function signInWithLoadedDashboard(page: import("@playwright/test").Page) {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === owner.organizationId);
  await expect(page.getByRole("link", { name: "Ouvrir la caisse" })).toBeVisible();
}

async function installDashboardTimingMarks(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const target = window as unknown as {
      __dashboardMarks?: {
        clickAt: number | null;
        firstMutationAt: number | null;
        pendingIndicatorAt: number | null;
        nextFrameAt: number | null;
        deadlinesAt: number | null;
        searchReadyAt: number | null;
        searchFocusAt: number | null;
        searchInputAt: number | null;
        cashPendingAt: number | null;
        completeAt: number | null;
      };
    };
    const marks = {
      clickAt: null as number | null,
      firstMutationAt: null as number | null,
      pendingIndicatorAt: null as number | null,
      nextFrameAt: null as number | null,
      deadlinesAt: null as number | null,
      searchReadyAt: null as number | null,
      searchFocusAt: null as number | null,
      searchInputAt: null as number | null,
      cashPendingAt: null as number | null,
      completeAt: null as number | null,
    };
    target.__dashboardMarks = marks;
    let armed = false;
    const now = () => performance.now();
    const visible = (element: Element | null) => Boolean(element && element.getClientRects().length > 0);
    const sample = () => {
      if (!armed) return;
      if (marks.pendingIndicatorAt === null
        && document.querySelector('[data-pending-indicator="true"].opacity-100')) {
        marks.pendingIndicatorAt = now();
      }
      const upcoming = document.querySelector('section[aria-labelledby="expiring-deadlines-heading"]');
      const expired = document.querySelector('section[aria-labelledby="expired-deadlines-heading"]');
      if (marks.deadlinesAt === null && visible(upcoming) && visible(expired)
        && expired?.querySelector("a")) marks.deadlinesAt = now();
      if (marks.searchReadyAt === null && visible(document.querySelector("#dashboard-member-search"))) {
        marks.searchReadyAt = now();
      }
      if (marks.cashPendingAt === null
        && visible(document.querySelector('section[aria-label="Résumé de la caisse"][aria-busy="true"]'))) {
        marks.cashPendingAt = now();
      }
      if (marks.completeAt === null && visible(upcoming) && visible(expired)
        && visible(document.querySelector('section[aria-labelledby="cash-overview-heading"] a[href*="/payments"]'))) {
        marks.completeAt = now();
      }
    };
    document.addEventListener("click", (event) => {
      const node = event.target;
      if (!(node instanceof Element)) return;
      const link = node.closest("a");
      const href = link?.getAttribute("href") ?? "";
      if (!href.startsWith("/dashboard") || armed) return;
      armed = true;
      marks.clickAt = now();
      setTimeout(() => {
        if (marks.nextFrameAt === null) marks.nextFrameAt = now();
        sample();
      }, 0);
      queueMicrotask(sample);
    }, true);
    document.addEventListener("focusin", (event) => {
      const node = event.target;
      if (armed && marks.searchFocusAt === null && node instanceof Element && node.id === "dashboard-member-search") {
        marks.searchFocusAt = now();
      }
    }, true);
    document.addEventListener("input", (event) => {
      const node = event.target;
      if (armed && marks.searchInputAt === null && node instanceof Element && node.id === "dashboard-member-search") {
        marks.searchInputAt = now();
      }
    }, true);
    new MutationObserver(() => {
      if (armed && marks.firstMutationAt === null) marks.firstMutationAt = now();
      sample();
    }).observe(document, {
      subtree: true, childList: true, attributes: true, attributeFilter: ["aria-busy", "class"],
    });
  });
}

async function visitDelayedDashboardViaSidebar(
  page: import("@playwright/test").Page,
  traffic: ApiTraffic,
  fixture: { organizationId?: string; organizationName?: string } = JOURNEY_FIXTURES.owner,
) {
  await page.getByRole("link", { name: "Membres", exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
  await installDashboardTimingMarks(page);
  const overviewBefore = traffic.count(watchedPaths.overview);
  const hold = holdDashboardCash(traffic);
  try {
    await followDashboardNavigation(page, "Tableau de bord");
    await hold.deadlines;
    await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === fixture.organizationId);
    await expect(page.getByRole("heading", { level: 1, name: fixture.organizationName! })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Rechercher un membre" })).toBeVisible();
    await expectDashboardDeadlinesVisible(page);
    await expectDelayedCashPending(page);
    return { hold, overviewBefore };
  } catch (error) {
    hold.release();
    delete traffic.holdOverviewCash;
    throw error;
  }
}

async function expectDashboardDeadlinesVisible(page: import("@playwright/test").Page) {
  for (const title of ["Paiements en retard", "Abonnements bientôt expirés", "Abonnements expirés"]) {
    await expect(page.getByRole("region", { name: title, exact: true }).getByRole("link", { name: "Voir tout" })).toBeVisible();
  }
}

async function expectDelayedCashPending(page: import("@playwright/test").Page) {
  const cash = page.getByRole("region", { name: "Résumé de la caisse" });
  await expect(cash).toHaveAttribute("aria-busy", "true");
  await expect(cash.getByRole("status")).toHaveText("Chargement du résumé de la caisse");
  return cash;
}

async function followDashboardNavigation(page: import("@playwright/test").Page, name: string | RegExp) {
  const menu = page.getByRole("button", { name: "Ouvrir le menu", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name }).filter({ visible: true }).first().click();
}

async function dashboardGeometry(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const upcomingSelector = 'section[aria-labelledby="expiring-deadlines-heading"], section[aria-label="Abonnements bientôt expirés"]';
    const expiredSelector = 'section[aria-labelledby="expired-deadlines-heading"], section[aria-label="Abonnements expirés"]';
    const rect = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`Missing dashboard element: ${selector}`);
      const box = element.getBoundingClientRect();
      return {
        left: box.left,
        top: box.top,
        right: box.right,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
      };
    };
    const upcomingElement = document.querySelector(upcomingSelector);
    const expiredElement = document.querySelector(expiredSelector);
    const cashElement = document.querySelector('section[aria-labelledby="cash-overview-heading"], section[aria-label="Résumé de la caisse"]');
    const detailsElement = document.querySelector('section[aria-labelledby="cash-details-heading"], section[aria-label="Détail de la caisse"]');
    if (!upcomingElement || !expiredElement || !cashElement || !detailsElement) throw new Error("Missing dashboard overview sections");
    const upcomingBox = upcomingElement.getBoundingClientRect();
    const expiredBox = expiredElement.getBoundingClientRect();
    const cashBox = cashElement.getBoundingClientRect();
    const upcomingBeforeExpired = Boolean(upcomingElement.compareDocumentPosition(expiredElement) & Node.DOCUMENT_POSITION_FOLLOWING)
      && ((Math.abs(upcomingBox.top - expiredBox.top) <= 1 && upcomingBox.right <= expiredBox.left + 1)
        || (upcomingBox.top < expiredBox.top && upcomingBox.bottom <= expiredBox.top + 1));
    return {
      header: rect("#dashboard-heading"),
      search: rect("#dashboard-member-search"),
      primary: rect('a[href^="/dashboard/members/register?"]'),
      frontDesk: rect("#front-desk-heading"),
      upcoming: rect(upcomingSelector),
      expired: rect(expiredSelector),
      cash: {
        left: cashBox.left,
        top: cashBox.top,
        right: cashBox.right,
        bottom: cashBox.bottom,
        width: cashBox.width,
        height: cashBox.height,
      },
      upcomingBeforeExpired,
      cashAroundLists: Boolean(cashElement.compareDocumentPosition(upcomingElement) & Node.DOCUMENT_POSITION_FOLLOWING)
        && upcomingBox.top + 1 >= cashBox.bottom
        && Boolean(expiredElement.compareDocumentPosition(detailsElement) & Node.DOCUMENT_POSITION_FOLLOWING)
        && detailsElement.getBoundingClientRect().top + 1 >= expiredBox.bottom,
      searchBeforeLists: (() => {
        const searchElement = document.querySelector("#dashboard-member-search");
        return Boolean(searchElement && (searchElement.compareDocumentPosition(upcomingElement) & Node.DOCUMENT_POSITION_FOLLOWING));
      })(),
      listsBeforeShortcutsAndAccess: (() => {
        const shortcuts = document.querySelector('nav[aria-label="Accès rapide"]');
        const access = [...document.querySelectorAll("details")].find((node) => node.querySelector("summary")?.textContent?.trim() === "Votre accès") ?? null;
        const follows = (first: Element, second: Element | null) =>
          Boolean(second && (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING));
        return follows(detailsElement, shortcuts) && follows(shortcuts ?? detailsElement, access);
      })(),
      expiredPending: expiredElement.getAttribute("aria-busy") === "true",
      overduePending: Boolean(document.querySelector('section[aria-label="Paiements en retard"][aria-busy="true"]')),
    };
  });
}

function assertStableDashboardGeometry(
  before: Awaited<ReturnType<typeof dashboardGeometry>>,
  after: Awaited<ReturnType<typeof dashboardGeometry>>,
) {
  for (const key of ["header", "search", "primary", "frontDesk", "upcoming", "expired"] as const) {
    if (key === "expired" && (before.expiredPending || after.expiredPending)) continue;
    const belowSettledOverdue = (key === "upcoming" || key === "expired") && before.overduePending !== after.overduePending;
    for (const edge of ["left", "top", "right", "bottom", "width", "height"] as const) {
      if (belowSettledOverdue && (edge === "top" || edge === "bottom")) continue;
      expect(Math.abs(before[key][edge] - after[key][edge]), `${key}.${edge} stays stable while the dashboard settles`).toBeLessThanOrEqual(1);
    }
  }
}

test("authorized Caisse controls appear before ledger rows in one request", async ({ page, traffic }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  let workspaceReceived = false;
  const release = streamGate();
  const ledgerBefore = traffic.count(watchedPaths.ledger);
  const contextBefore = traffic.count(watchedPaths.context);
  const legacyLedgerBefore = traffic.count("/payments");
  traffic.holdLedgerRows = { workspace: () => { workspaceReceived = true; }, release: release.promise };
  try {
    await page.goto(`/dashboard/payments?organization=${owner.organizationId}`, { waitUntil: "commit" });
    await expect.poll(() => workspaceReceived).toBe(true);
    await expect(page.getByRole("heading", { level: 1, name: "Caisse", exact: true })).toBeVisible();
    await expect(page.locator("#ledger-site")).toBeEnabled();
    await expect(page.getByRole("table")).toHaveCount(0);
    expect(traffic.count(watchedPaths.ledger) - ledgerBefore).toBe(1);
    expect(traffic.count(watchedPaths.context) - contextBefore).toBe(0);
    expect(traffic.count("/payments") - legacyLedgerBefore).toBe(0);
  } finally {
    release.resolve();
    delete traffic.holdLedgerRows;
  }
});

test("a truncated Caisse response preserves an active collector for the next filter change", async ({ page, traffic }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const collector = JOURNEY_FIXTURES.manager.userId;
  await signIn(page, owner);
  let workspaceReceived = false;
  const release = streamGate();
  traffic.holdLedgerRows = { workspace: () => { workspaceReceived = true; }, release: release.promise, truncate: true };
  try {
    await page.goto(`/dashboard/payments?organization=${owner.organizationId}&recordedByAuthUserId=${collector}`, { waitUntil: "commit" });
    await expect.poll(() => workspaceReceived).toBe(true);
    release.resolve();
    await expect(page.getByText("Filtre encaisseur conservé.")).toBeVisible();
    await expect(page.locator('input[name="recordedByAuthUserId"]')).toHaveValue(collector);
    await page.locator("#ledger-site").selectOption(JOURNEY_SITES.primary.id);
    await page.getByRole("button", { name: "Appliquer les filtres" }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("recordedByAuthUserId") === collector &&
      url.searchParams.get("siteId") === JOURNEY_SITES.primary.id);
  } finally {
    release.resolve();
    delete traffic.holdLedgerRows;
  }
});

test("Caisse clears a pending collector before applying another filter", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  const reset = page.getByRole("link", { name: "Réinitialiser", exact: true });
  await page.goto(`/dashboard/payments?organization=${owner.organizationId}`);
  await expect(page.locator("#ledger-site")).toBeEnabled();
  await expect(reset).toHaveCount(0);
  await page.goto(`/dashboard/payments?organization=${owner.organizationId}&reversal=active`);
  await page.getByRole("button", { name: "Afficher les encaisseurs", exact: true }).click();
  await page.getByRole("option", { name: new RegExp(JOURNEY_FIXTURES.manager.userId) }).click();
  const collector = page.locator('input[name="recordedByAuthUserId"]');
  await expect(collector).toHaveValue(JOURNEY_FIXTURES.manager.userId);
  await expect(page.getByText("Les filtres ont changé. La liste affiche encore les filtres précédents.")).toBeVisible();
  await reset.click();
  await test.step("clear pending collector", async () => {
    await expect(collector, "pending collector must be cleared").toHaveValue("");
  });
  await expect(page).toHaveURL(url => !url.searchParams.has("reversal"));
  await expect(reset).toHaveCount(0);
  await expect(page.locator("#ledger-site")).toBeFocused();
  await page.locator("#ledger-site").selectOption(JOURNEY_SITES.primary.id);
  await page.getByRole("button", { name: "Appliquer les filtres" }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("siteId") === JOURNEY_SITES.primary.id &&
    !url.searchParams.has("recordedByAuthUserId"));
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
  await page.getByRole("button", { name: "Appliquer les filtres" }).click();
  await expect(page).toHaveURL(new RegExp(`siteId=${primary.id}`));
  await expect(page.getByRole("heading", { name: "Caisse", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Afficher les encaisseurs", exact: true })).toBeEnabled();

  const staffOpenBefore = traffic.count(watchedPaths.staff);
  const contextOpenBefore = traffic.count(watchedPaths.context);
  await page.getByRole("button", { name: "Afficher les encaisseurs", exact: true }).click();
  await expect.poll(() => traffic.count(watchedPaths.staff) - staffOpenBefore, { timeout: 20_000 }).toBe(1);
  const managerOption = page.getByRole("option", { name: managerCollector });
  await expect(managerOption).toBeVisible();

  const collectorInput = page.getByRole("combobox", { name: "Encaissé par" });
  await collectorInput.focus();
  await collectorInput.fill(JOURNEY_FIXTURES.manager.userId);
  await expect(managerOption).toBeVisible();
  await expect.poll(() => traffic.count(watchedPaths.staff) - staffOpenBefore, { timeout: 20_000 }).toBe(2);
  expect(traffic.count(watchedPaths.context) - contextOpenBefore, "collector lookups read no context").toBe(0);
  const managerOptionId = await managerOption.getAttribute("id");
  for (let attempts = 0; attempts < 10; attempts += 1) {
    if ((await collectorInput.getAttribute("aria-activedescendant")) === managerOptionId) break;
    await page.keyboard.press("ArrowDown");
  }
  await expect(collectorInput).toHaveAttribute("aria-activedescendant", managerOptionId ?? "");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Appliquer les filtres" }).click();
  await expect(page).toHaveURL(new RegExp(`recordedByAuthUserId=${JOURNEY_FIXTURES.manager.userId}`));
  await expect(page).toHaveURL(new RegExp(`siteId=${primary.id}`));

  await page.getByRole("button", { name: "Afficher les encaisseurs", exact: true }).click();
  await page.getByRole("option", { name: "Tous les encaisseurs" }).click();
  await page.getByRole("button", { name: "Appliquer les filtres" }).click();
  await expect(page).not.toHaveURL(/recordedByAuthUserId=/);

  await page.goto(`/dashboard/payments?organization=${owner.organizationId}&recordedByAuthUserId=00000000-0000-4000-8000-000000000999`);
  await expect(page.getByRole("heading", { name: "Caisse", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Afficher les encaisseurs", exact: true }).click();
  await expect(page.getByText("Auteur inconnu")).toBeVisible();
});

test("Owner Caisse keeps malformed dates while changing another filter", async ({ page, traffic }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const site = JOURNEY_SITES.primary.id;
  await signIn(page, owner);
  const ledgerBefore = traffic.count(watchedPaths.ledger);
  await page.goto(`/dashboard/payments?organization=${owner.organizationId}&receivedFrom=2026-02-31&receivedTo=2026-03-05`);
  const from = page.locator("#ledger-received-from");
  await expect(from).toHaveValue("2026-02-31");
  await expect(page.locator("#ledger-date-issue")).toBeVisible();
  expect(traffic.count(watchedPaths.ledger)).toBe(ledgerBefore);

  await page.locator("#ledger-site").selectOption(site);
  await page.getByRole("button", { name: "Appliquer les filtres" }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("siteId") === site && url.searchParams.get("receivedFrom") === "2026-02-31" && url.searchParams.get("receivedTo") === "2026-03-05");
  await expect(from).toHaveValue("2026-02-31");
  expect(traffic.count(watchedPaths.ledger)).toBe(ledgerBefore);

  await from.fill("2026-02-28");
  await from.press("Enter");
  await expect(page).toHaveURL(url => url.searchParams.get("siteId") === site && url.searchParams.get("receivedFrom") === "2026-02-28" && url.searchParams.get("receivedTo") === "2026-03-05");
  await expect(page.locator("#ledger-date-issue")).toHaveCount(0);
  await expect.poll(() => traffic.count(watchedPaths.ledger)).toBe(ledgerBefore + 1);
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
      await expect(second.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
      await page.goto(membersUrl(owner.organizationId));
      await expect(page.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
    });
    await addMemberControl(page).click();
    const dialog = page.getByRole("dialog", { name: "Ajouter un membre" });
    await dialog.getByLabel("Site", { exact: true }).selectOption(JOURNEY_SITES.primary.id);
    await dialog.getByLabel("Prénom", { exact: true }).fill(firstName);
    await dialog.getByLabel("Nom", { exact: true }).fill("Expired");
    await test.step("reject expired access after refresh revocation without a member write", async () => {
      acceptance.auth.revokeSessions(owner);
      await replaceAccessToken(context, acceptance.auth.tokenFor(owner, -60));
      await dialog.getByRole("button", { name: "Ajouter le membre", exact: true }).click();
      await expect(page).toHaveURL(/\/login(?:\?|$)/);
      await second.reload();
      await expect(second).toHaveURL(/\/login(?:\?|$)/);
      expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`), "a revoked session writes no member").toHaveLength(0);
    });
    await signIn(second, owner);
    await second.goto(membersUrl(owner.organizationId));
    await expect(second.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
  } finally {
    await second.close();
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`);
  }
});

test("logout ends only the current device and its old session cannot be reused", async ({ page, context, browser, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const otherDevice = await browser.newContext({ baseURL: LOCAL_WEB_URL });
  const revocations: string[] = [];
  const stop = acceptance.auth.observe(({ path }) => {
    if (path === "/auth/v1/logout") revocations.push(path);
  });
  try {
    const other = await otherDevice.newPage();
    await signIn(page, owner);
    await signIn(other, owner);
    const copied = (await context.cookies()).filter(({ name }) => name.startsWith("sb-"));
    expect(copied.length, "the first device holds a session").toBeGreaterThan(0);

    await page.goto(membersUrl(owner.organizationId));
    await signOut(page);
    await expect(page).toHaveURL(url => url.pathname === "/");
    expect((await context.cookies()).filter(({ name }) => name.startsWith("sb-")), "logout leaves no session cookie").toEqual([]);
    await expect.poll(() => revocations.length, { message: "the session is revoked after the redirect" }).toBe(1);
    await page.goto(membersUrl(owner.organizationId));
    await expect(page).toHaveURL(/\/login(?:\?|$)/);

    await test.step("a session copied before logout cannot be refreshed", async () => {
      await context.addCookies(copied);
      await replaceAccessToken(context, acceptance.auth.tokenFor(owner, -60));
      await page.goto(membersUrl(owner.organizationId));
      await expect(page).toHaveURL(/\/login(?:\?|$)/);
    });

    await test.step("the second device still refreshes and stays signed in", async () => {
      await replaceAccessToken(otherDevice, acceptance.auth.tokenFor(owner, -60));
      await other.goto(membersUrl(owner.organizationId));
      await expect(other.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
    });
    expect(revocations, "one logout sends one revocation").toHaveLength(1);
  } finally {
    stop();
    await otherDevice.close();
  }
});

test("a pending member submission disables repeated input and stores exactly one member", async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const firstName = `Pending${randomUUID()}`;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  await addMemberControl(page).click();
  const dialog = page.getByRole("dialog", { name: "Ajouter un membre" });
  await dialog.getByLabel("Site", { exact: true }).selectOption(JOURNEY_SITES.primary.id);
  await dialog.getByLabel("Prénom", { exact: true }).fill(firstName);
  await dialog.getByLabel("Nom", { exact: true }).fill("Pending");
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
      await dialog.getByRole("button", { name: "Ajouter le membre", exact: true }).click();
      await expect.poll(() => actions).toBe(1);
      await expect(dialog.getByRole("button", { name: "Enregistrement…", exact: true })).toBeDisabled();
      await expect(dialog.getByLabel("Prénom", { exact: true })).toBeDisabled();
      await page.keyboard.press("Enter");
      expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND first_name = '${firstName}'`), "the held action has not written yet").toHaveLength(0);
    });
    await test.step("release the real backend write and verify exactly one persisted member", async () => {
      release();
      const success = page.getByRole("dialog", { name: "Membre ajouté" });
      await expect(success).toBeVisible();
      await expect(page).toHaveURL(membersUrl(owner.organizationId));
      await success.getByRole("link", { name: "Voir le membre" }).click();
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
    await expect(second.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
    await signOut(page);
    await expect(page).toHaveURL(/\/$/);
    await test.step("the second tab cannot regain protected data after logout", async () => {
      await second.reload();
      await expect(second).toHaveURL(/\/login(?:\?|$)/);
      await expect(second.getByRole("heading", { name: "Membres", exact: true })).toHaveCount(0);
      await expect(second.getByRole("button", { name: "Se connecter", exact: true })).toBeVisible();
    });
    await signIn(second, owner);
    await second.goto(membersUrl(owner.organizationId));
    await expect(second.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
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
    await expect(page.getByRole("heading", { name: "Membres", exact: true }), "the signed-in Owner sees the scoped member list").toBeVisible();
  });
  await test.step("log out and use Back against a protected page", async () => {
    await signOut(page);
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    await expect(page, "history navigation must return to the login boundary").toHaveURL(/\/login(?:\?|$)/);
    await expect(page.getByRole("button", { name: "Se connecter", exact: true }), "logged-out history renders the login form").toBeVisible();
    await page.goto(membersUrl(organizationId));
    await expect(page, "direct protected navigation also requires sign-in").toHaveURL(/\/login(?:\?|$)/);
  });
  await test.step("sign in again and confirm the original organization", async () => {
    await signIn(page, owner);
    await page.goto(membersUrl(organizationId));
    await expect(page.getByRole("heading", { name: "Membres", exact: true }), "re-entry restores an authorized positive page").toBeVisible();
    await expect(page, "re-entry preserves the original organization").toHaveURL(membersUrl(organizationId));
  });
});

test("Owner add-member dialog supports keyboard dismissal and return focus", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  const trigger = addMemberControl(page);
  const dialog = page.getByRole("dialog", { name: "Ajouter un membre" });
  await test.step("open and traverse the narrow dialog using the keyboard", async () => {
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(dialog, "keyboard activation opens the member form").toBeVisible();
    await expect(dialog, "the dialog fits within the narrow viewport").toBeInViewport({ ratio: 1 });
    await expect(dialog.getByLabel("Site", { exact: true }), "initial focus reaches the first form field").toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("Prénom", { exact: true }), "Tab advances to first name").toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("Nom", { exact: true }), "Tab remains inside the form").toBeFocused();
    const cancel = dialog.getByRole("button", { name: "Annuler", exact: true });
    await cancel.focus();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Fermer la fenêtre d’ajout de membre", exact: true }), "Tab wraps from the final control inside the modal").toBeFocused();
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


async function expectNoOwnerDashboard(page: import("@playwright/test").Page) {
  await expect(page.getByText(JOURNEY_FIXTURES.owner.email, { exact: true })).toBeHidden();
  await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeHidden();
  await expect(page.getByText("Journey Reader", { exact: true })).toBeHidden();
}

async function logoutInOtherTab(context: import("@playwright/test").BrowserContext) {
  const other = await context.newPage();
  await other.goto(`${LOCAL_WEB_URL}/logout`);
  await other.waitForURL(url => new URL(url).pathname === "/");
  return other;
}

test("WP04 owner logout hides the other tab before navigation", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(`/dashboard?organization=${owner.organizationId}`);
  await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeVisible();
  await openAccountMenuAs(page, owner.email);
  const other = await logoutInOtherTab(context);
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expectNoOwnerDashboard(page);
  await expect(page.getByRole("button", { name: "Se connecter", exact: true })).toBeVisible();
  await other.close();
});

test("WP04 owner switching to staff replaces the other tab", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  await expect(page.getByText("Journey Reader", { exact: true })).toBeVisible();
  const other = await logoutInOtherTab(context);
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await signIn(other, JOURNEY_FIXTURES.manager);
  await expect(page.getByText(owner.email, { exact: true })).toHaveCount(0);
  await page.goto(`/dashboard?organization=${owner.organizationId}`);
  await expectSignedInAs(page, JOURNEY_FIXTURES.manager.email, owner.email);
  await other.close();
});

test("WP04 staff switching to owner replaces the other tab", async ({ page, context }) => {
  const manager = JOURNEY_FIXTURES.manager;
  await signIn(page, manager);
  await page.goto(`/dashboard?organization=${manager.organizationId}`);
  await openAccountMenuAs(page, manager.email);
  const other = await logoutInOtherTab(context);
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(page.getByText(manager.email, { exact: true })).toHaveCount(0);
  await signIn(other, JOURNEY_FIXTURES.owner);
  await page.goto(`/dashboard?organization=${JOURNEY_FIXTURES.owner.organizationId}`);
  await expectSignedInAs(page, JOURNEY_FIXTURES.owner.email, manager.email);
  await other.close();
});

test("WP04 switching organizations does not keep the previous organization", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const secondary = JOURNEY_FIXTURES.multiOrganization;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  await expect(page.getByText(owner.organizationName!, { exact: true }).filter({ visible: true }).first()).toBeVisible();
  const other = await logoutInOtherTab(context);
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await signIn(other, secondary);
  if (new URL(other.url()).pathname === "/select-organization") {
    await other.getByRole("link", { name: secondary.secondaryOrganizationName! }).click();
  }
  await other.goto(membersUrl(secondary.secondaryOrganizationId!));
  await expect(other.getByText(secondary.secondaryOrganizationName!, { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await page.goto(membersUrl(secondary.secondaryOrganizationId!));
  await expect(page.getByText(owner.organizationName!, { exact: true })).toHaveCount(0);
  await expect(page.getByText(owner.email, { exact: true })).toHaveCount(0);
  await expect(page.getByText(secondary.secondaryOrganizationName!, { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await other.close();
});

test("WP04 a delayed previous-identity response cannot restore owner content", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(`/dashboard?organization=${owner.organizationId}`);
  await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeVisible();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let captured = false;
  await page.route("**/dashboard**", async route => {
    if (!route.request().headers()["rsc"]) return route.continue();
    const response = await route.fetch();
    captured = true;
    await hold;
    await route.fulfill({ response });
  });
  await page.getByRole("link", { name: "Membres", exact: true }).filter({ visible: true }).first().click();
  await expect.poll(() => captured).toBe(true);
  const other = await logoutInOtherTab(context);
  await expect(page.locator("html")).toHaveAttribute("data-gymtrack-session-stale", "true");
  await expect(page.getByText(owner.email, { exact: true }).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByText("Journey Reader", { exact: true })).toBeHidden();
  await signIn(other, JOURNEY_FIXTURES.manager);
  release();
  await expect(page.getByText(owner.email, { exact: true }).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeHidden();
  await expect(page.getByText("Journey Reader", { exact: true })).toBeHidden();
  await page.goto(`/dashboard?organization=${JOURNEY_FIXTURES.manager.organizationId}`);
  await expectSignedInAs(page, JOURNEY_FIXTURES.manager.email, owner.email);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await other.close();
});

test("WP04 back after logout does not restore owner content", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  await expect(page.getByText("Journey Reader", { exact: true })).toBeVisible();
  const other = await logoutInOtherTab(context);
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await page.goBack();
  await expect(page.getByText(owner.email, { exact: true }).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByText("Journey Reader", { exact: true })).toBeHidden();
  await signIn(other, JOURNEY_FIXTURES.manager);
  await page.goForward().catch(() => undefined);
  await page.goto(`/dashboard?organization=${owner.organizationId}`);
  await expectSignedInAs(page, JOURNEY_FIXTURES.manager.email, owner.email);
  await other.close();
});

test("WP04 a frozen tab drops owner content when it resumes", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(`/dashboard?organization=${owner.organizationId}`);
  await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeVisible();
  await openAccountMenuAs(page, owner.email);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
  const other = await logoutInOtherTab(context);
  await signIn(other, JOURNEY_FIXTURES.manager);
  await cdp.send("Page.setWebLifecycleState", { state: "active" });
  await page.bringToFront();
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeHidden();
  await expect(page.getByText(owner.email, { exact: true }).filter({ visible: true })).toHaveCount(0);
  await page.goto(`/dashboard?organization=${owner.organizationId}`);
  await expectSignedInAs(page, JOURNEY_FIXTURES.manager.email, owner.email);
  await other.close();
});

test("WP04 protected dashboard markup starts hidden before hydration", async ({ browser, context, page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  const unhydrated = await browser.newContext({ javaScriptEnabled: false, storageState: await context.storageState() });
  try {
    const tab = await unhydrated.newPage();
    const url = new URL(`/dashboard?organization=${owner.organizationId}`, page.url());
    await tab.goto(url.href);
    const scope = tab.locator("[data-gymtrack-protected-content][hidden]").first();
    await expect(scope).toBeAttached();
    await expect(scope).toBeHidden();
  } finally {
    await unhydrated.close();
  }
});

test("WP04 storage fallback works when BroadcastChannel is unavailable", async ({ context }) => {
  await context.addInitScript(() => {
    Object.defineProperty(window, "BroadcastChannel", { configurable: true, value: undefined });
    Object.defineProperty(window, "cookieStore", { configurable: true, value: undefined });
  });
  const owner = JOURNEY_FIXTURES.owner;
  const tab = await context.newPage();
  await signIn(tab, owner);
  await tab.goto(`/dashboard?organization=${owner.organizationId}`);
  await expect(tab.getByRole("heading", { name: "Résumé de la caisse" })).toBeVisible();
  const other = await logoutInOtherTab(context);
  await expect(tab).toHaveURL(/\/login(?:\?|$)/);
  await expect(tab.getByText(owner.email, { exact: true })).toBeHidden();
  await signIn(other, JOURNEY_FIXTURES.manager);
  await tab.goto(`/dashboard?organization=${owner.organizationId}`);
  await expectSignedInAs(tab, JOURNEY_FIXTURES.manager.email, owner.email);
  await tab.close();
  await other.close();
});

test("WP04 checks cookie changes when cross-tab signals are unavailable", async ({ page, context }) => {
  await context.addInitScript(() => {
    Object.defineProperty(window, "BroadcastChannel", { configurable: true, value: undefined });
    Object.defineProperty(window, "cookieStore", { configurable: true, value: undefined });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    const read = Storage.prototype.getItem;
    const write = Storage.prototype.setItem;
    Storage.prototype.getItem = function (key) {
      if (key.startsWith("gymtrack-session-")) throw new Error("Session storage signal unavailable");
      return read.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("gymtrack-session-")) throw new Error("Session storage signal unavailable");
      return write.call(this, key, value);
    };
  });
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  await expect(page.getByText("Journey Reader", { exact: true })).toBeVisible();
  const other = await logoutInOtherTab(context);
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(page.getByText("Journey Reader", { exact: true })).toBeHidden();
  await other.close();
});

test("WP04 repeated logout and login never leaves the previous identity visible", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const manager = JOURNEY_FIXTURES.manager;
  await signIn(page, owner);
  await page.goto(`/dashboard?organization=${owner.organizationId}`);
  await openAccountMenuAs(page, owner.email);
  for (const next of [manager, owner, manager]) {
    const other = await logoutInOtherTab(context);
    await expect(page).toHaveURL(/\/login(?:\?|$)/);
    await signIn(other, next);
    await page.goto(`/dashboard?organization=${next.organizationId}`);
    const previous = next.email === owner.email ? manager.email : owner.email;
    await expectSignedInAs(page, next.email, previous);
    await openAccountMenuAs(page, next.email);
    await other.close();
  }
});

test("WP04 an open dialog closes when another tab logs out", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  await addMemberControl(page).click();
  await expect(page.getByRole("dialog", { name: "Ajouter un membre" })).toBeVisible();
  const other = await logoutInOtherTab(context);
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(page.getByRole("dialog", { name: "Ajouter un membre" })).toHaveCount(0);
  await expect(page.getByText("Journey Reader", { exact: true })).toHaveCount(0);
  await other.close();
});

test("WP04 ordinary dashboard navigation does not refresh from session signals", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(`/dashboard?organization=${owner.organizationId}`);
  await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeVisible();
  let documents = 0;
  page.on("request", request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents += 1;
  });
  await page.getByRole("link", { name: "Membres", exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
  expect(documents).toBe(0);
  await expect(page.getByText("Vérification de votre accès…")).toHaveCount(0);
});

test("WP04 an offline tab restored later does not show the previous owner", async ({ page, context }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(`/dashboard?organization=${owner.organizationId}`);
  await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeVisible();
  await openAccountMenuAs(page, owner.email);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  const other = await logoutInOtherTab(context);
  await signIn(other, JOURNEY_FIXTURES.manager);
  await expect(page.getByText(owner.email, { exact: true }).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Résumé de la caisse" })).toBeHidden();
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === owner.organizationId);
  await expectSignedInAs(page, JOURNEY_FIXTURES.manager.email, owner.email);
  await other.close();
});

test("WP04 persisted restore stays masked until a fresh online document", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  const member = page.getByText("Journey Reader", { exact: true });
  await expect(member).toBeVisible();

  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(member).toBeHidden();
  const retry = page.getByRole("button", { name: "Réessayer", exact: true });
  await expect(retry).toBeVisible();
  const freshDocument = page.waitForEvent("framenavigated", frame => frame === page.mainFrame());
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  });
  await retry.click();
  await freshDocument;
  await expect(member).toBeVisible();
});

test("WP04 a long tab return rechecks access and reloads with current page permission before revealing members", async ({ page, acceptance }) => {
  await page.clock.install();
  const actor = JOURNEY_FIXTURES.scopedStaff;
  await signIn(page, actor);
  await page.goto(membersUrl(actor.organizationId));
  const member = page.getByText("Journey Reader", { exact: true });
  await expect(member).toBeVisible();
  const visibility = (value: "visible" | "hidden") => page.evaluate(state => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
    const memberShown = Array.from(document.body.querySelectorAll("*")).some(element =>
      element.childElementCount === 0 && element.textContent?.trim() === "Journey Reader" && element.checkVisibility());
    return { stale: document.documentElement.getAttribute("data-gymtrack-session-stale"), memberShown };
  }, value);

  let briefNavigations = 0;
  const countNavigation = (frame: Frame) => {
    if (frame === page.mainFrame()) briefNavigations++;
  };
  page.on("framenavigated", countNavigation);
  try {
    expect(await visibility("hidden")).toEqual({ stale: null, memberShown: true });
    await page.clock.fastForward(5_000);
    expect(await visibility("visible")).toEqual({ stale: null, memberShown: true });
    await expect(member).toBeVisible();
  } finally {
    page.off("framenavigated", countNavigation);
  }
  expect(briefNavigations, "a brief tab switch keeps the page").toBe(0);

  let releaseRequest: () => void = () => {};
  const held = new Promise<void>(resolve => { releaseRequest = resolve; });
  await page.route("**/dashboard/members*", async route => {
    if (route.request().isNavigationRequest()) await held;
    await route.continue();
  });
  acceptance.harness.adminSql(`DELETE FROM app.staff_role_permissions
    WHERE staff_role_id = '${actor.customRoleId}' AND permission_key = 'members.read'`);
  try {
    const request = page.waitForRequest(req => req.isNavigationRequest() && new URL(req.url()).pathname === "/dashboard/members");
    const response = page.waitForEvent("framenavigated", frame => frame === page.mainFrame());
    try {
      await visibility("hidden");
      await page.clock.fastForward(61_000);
      expect(await visibility("visible")).toEqual({ stale: "true", memberShown: false });
      await request;
    } finally {
      releaseRequest();
    }
    await response;
    await expect(page.getByText("Votre rôle ne donne pas accès à la page Membres.", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Membres", exact: true })).toHaveCount(0);
    await expect(member).toHaveCount(0);
  } finally {
    acceptance.harness.adminSql(`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES ('${actor.customRoleId}', 'members.read') ON CONFLICT DO NOTHING`);
  }
});
