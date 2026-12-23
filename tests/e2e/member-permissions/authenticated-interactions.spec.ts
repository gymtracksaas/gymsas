import { spawn } from "node:child_process";
import { createServer, request as sendHttp } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test as baseTest, expect, type BrowserContext, type Frame } from "@playwright/test";
import { addMemberControl, membersUrl, signIn, signOut } from "./browser-steps.ts";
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
  traffic.responses.set(countPath, { status: 200, body: { total: 7, importantAnnouncement: null } });
  traffic.responses.set(feedPath, { status: 200, body: { total: 0, items: [], importantAnnouncement: null } });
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
    traffic.responses.set(countPath, { status: 200, body: { total: 3, importantAnnouncement: null } });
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
  traffic.responses.set(countPath, { status: 200, body: { total: 7, importantAnnouncement: null }, release: countResponse.promise });
  traffic.responses.set(feedPath, { status: 200, body: { total: 0, items: [], importantAnnouncement: null }, release: feedResponse.promise });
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
  traffic.responses.set(countPath, { status: 200, body: { total: 7, importantAnnouncement: null } });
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
    traffic.responses.set(countPath, { status: 200, body: { total: 8, importantAnnouncement: null } });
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
    await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.search === `?organization=${JOURNEY_FIXTURES.owner.organizationId}`);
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
      if (document.querySelector('section[aria-label="Cash overview"][aria-busy="true"]')) {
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
    await expect(page.getByRole("link", { name: "New member & cash" })).toBeVisible();
    await expect(page.getByLabel("Find a member")).toBeVisible();
    for (const title of ["Expiring soon", "Expired"]) {
      const deadline = page.getByRole("region", { name: title, exact: true });
      await expect(deadline.getByRole("link", { name: "View all" })).toBeVisible();
      await expect(deadline.getByText(/temporarily unavailable/)).toHaveCount(0);
    }
    expect(traffic.count(watchedPaths.context) - contextBefore).toBe(0);
    expect(traffic.count(watchedPaths.overview) - overviewBefore).toBe(1);
    const cash = page.getByRole("region", { name: "Cash overview" });
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("observed-cash-busy"))).toBe("true");
    await expect(cash.getByRole("status")).toHaveText("This list is temporarily unavailable. Try again from the dashboard.");
    await expect(cash).not.toHaveAttribute("aria-busy", "true");
  } finally {
    lock.stdin.end("ROLLBACK;\n");
    await closed;
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "Cash overview" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the cash ledger" })).toBeVisible();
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
    const cash = page.getByRole("region", { name: "Cash overview" });
    const search = page.getByRole("searchbox", { name: "Find a member" });
    await expect(search).toBeVisible();
    await search.focus();
    await expect(search).toBeFocused();
    await page.keyboard.type("streaming-search-probe");
    await expect(search).toHaveValue("streaming-search-probe");
    await expect(search).toBeFocused();
    const primary = page.getByRole("link", { name: "New member & cash", exact: true });
    await expect(primary).toBeVisible();
    await expect(primary).toBeEnabled();
    await expect(primary).toHaveAttribute("href", `/dashboard/members/register?organization=${owner.organizationId}`);
    expect(traffic.count(watchedPaths.overview) - delayed.overviewBefore, "the dashboard opens one overview").toBe(1);
    expect(dashboardDocuments.length - documentsBefore, "sidebar return keeps the document").toBe(0);
    const before = await dashboardGeometry(page);
    expect(before.expiredBeforeCash, "deadline previews precede the pending cash section").toBe(true);

    hold.release();
    await expect(cash).not.toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("link", { name: "Open the cash ledger" })).toBeVisible();
    const after = await dashboardGeometry(page);
    expect(after.expiredBeforeCash, "deadline previews remain before the cash breakdown").toBe(true);
    assertStableDashboardGeometry(before, after);
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("streaming-search-probe");
    expect(traffic.count(watchedPaths.overview) - delayed.overviewBefore, "releasing cash opens no second overview").toBe(1);
    expect(dashboardDocuments.length - documentsBefore, "releasing cash adds no second document").toBe(0);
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
  await expect(page.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
  const overviewBefore = traffic.count(watchedPaths.overview);
  const hold = holdDashboardExpired(traffic);
  try {
    await followDashboardNavigation(page, "Dashboard");
    await hold.expired;
    await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === owner.organizationId);
    const upcoming = page.getByRole("region", { name: "Expiring soon", exact: true });
    const expired = page.getByRole("region", { name: "Expired", exact: true });
    const cash = page.getByRole("region", { name: "Cash overview" });
    await expect(page.getByRole("heading", { level: 1, name: owner.organizationName! })).toBeVisible();
    await expect(upcoming.getByRole("link", { name: "View all" })).toBeVisible();
    await expect(expired).toHaveAttribute("aria-busy", "true");
    await expect(cash).toHaveAttribute("aria-busy", "true");
    await expect(cash.getByRole("status")).toHaveText("Loading cash overview");
    expect(traffic.count(watchedPaths.overview) - overviewBefore, "slow expired preview opens one overview").toBe(1);

    const search = page.getByRole("searchbox", { name: "Find a member" });
    await expect(search).toBeVisible();
    await search.focus();
    await expect(search).toBeFocused();
    await page.keyboard.type("slow-expired-probe");
    await expect(search).toHaveValue("slow-expired-probe");
    await expect(search).toBeFocused();
    const action = page.getByRole("link", { name: "New member & cash", exact: true });
    await expect(action).toBeVisible();
    await expect(action).toBeEnabled();
    await expect(action).toHaveAttribute("href", `/dashboard/members/register?organization=${owner.organizationId}`);
    const before = await dashboardGeometry(page);
    expect(before.expiredPending, "expired preview is still pending before release").toBe(true);
    expect(before.upcomingBeforeExpired, "upcoming preview precedes the pending expired preview").toBe(true);
    expect(before.expiredBeforeCash, "pending expired preview precedes pending cash").toBe(true);

    hold.release();
    await hold.finished;
    await expect(expired.getByRole("link", { name: "View all" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Cash overview" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open the cash ledger" })).toBeVisible();
    const after = await dashboardGeometry(page);
    expect(after.expiredPending, "expired preview settled after release").toBe(false);
    expect(after.upcomingBeforeExpired, "upcoming preview remains before released expired preview").toBe(true);
    expect(after.expiredBeforeCash, "slow expired release keeps deadline previews before cash").toBe(true);
    assertStableDashboardGeometry(before, after);
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("slow-expired-probe");
    expect(traffic.count(watchedPaths.overview) - overviewBefore, "slow expired release opens no second overview").toBe(1);
  } finally {
    hold.release();
    delete traffic.holdOverviewExpired;
  }
});

test("dashboard delayed cash New member & cash action navigates before cash resolves", async ({ page, traffic }) => {
  const owner = JOURNEY_FIXTURES.owner;
  let hold: ReturnType<typeof holdDashboardCash> | undefined;
  try {
    await signInWithLoadedDashboard(page);
    const delayed = await visitDelayedDashboardViaSidebar(page, traffic);
    hold = delayed.hold;
    await page.getByRole("link", { name: "New member & cash", exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === "/dashboard/members/register" && url.searchParams.get("organization") === owner.organizationId);
    await expect(page.getByRole("heading", { name: "Register a member & collect cash", exact: true })).toBeVisible();
    expect(traffic.count(watchedPaths.overview) - delayed.overviewBefore, "the action opens no second overview").toBe(1);
  } finally {
    hold?.release();
    delete traffic.holdOverviewCash;
  }
});

test("dashboard delayed cash refresh keeps one overview and deadline previews before cash", async ({ page, traffic }) => {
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
      const cash = document.querySelector('section[aria-label="Cash overview"]');
      return Boolean(
        document.querySelector("#dashboard-heading") &&
        document.querySelector("#dashboard-member-search") &&
        expiring?.querySelector("a") &&
        expired?.querySelector("a") &&
        cash?.getAttribute("aria-busy") === "true" &&
        expired.compareDocumentPosition(cash) & Node.DOCUMENT_POSITION_FOLLOWING &&
        cash.getBoundingClientRect().top + 1 >= expired.getBoundingClientRect().bottom,
      );
    }), { message: "refresh shows deadline previews before pending cash" }).toBe(true);
    expect(traffic.count(watchedPaths.overview) - overviewBefore, "refresh opens one overview").toBe(1);
    expect(dashboardDocuments.length - documentsBefore, "refresh replaces one dashboard document").toBe(1);
    hold.release();
    await expect(page.getByRole("link", { name: "Open the cash ledger" })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Find a member" })).toBeVisible();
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
    await expect(page.getByText(owner.email, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    const other = await logoutInOtherTab(context);
    try {
      await expect(page).toHaveURL(/\/login(?:\?|$)/);
      await expectNoOwnerDashboard(page);
      await expect(page.getByLabel("Find a member")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "New member & cash", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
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
  await expect(page.getByRole("searchbox", { name: "Find a member" })).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-gymtrack-session-stale", "true");

  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Switch organization/ }).click();
  await expect(page).toHaveURL(url => url.pathname === "/select-organization");
  const overviewBeforeSwitch = traffic.count(watchedPaths.overview);
  await page.getByRole("link", { name: multi.secondaryOrganizationName! }).click();
  await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === multi.secondaryOrganizationId);
  await expect(page.getByRole("heading", { level: 1, name: multi.secondaryOrganizationName! })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: multi.organizationName! })).toHaveCount(0);
  await expect(page.getByText(multi.organizationName!, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Find a member" })).toBeVisible();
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
    await expect(page.getByRole("searchbox", { name: "Find a member" })).toBeVisible();
    const delayed = await visitDelayedDashboardViaSidebar(page, traffic, multi);
    hold = delayed.hold;
    const primarySearch = page.getByRole("searchbox", { name: "Find a member" });
    await expect(primarySearch).toBeVisible();
    await primarySearch.focus();
    await expect(primarySearch).toBeFocused();
    await page.keyboard.type("primary-search-probe");
    await expect(primarySearch).toHaveValue("primary-search-probe");
    await expect(primarySearch).toBeFocused();
    const primaryAction = page.getByRole("link", { name: "New member & cash", exact: true });
    await expect(primaryAction).toBeVisible();
    await expect(primaryAction).toBeEnabled();
    await expect(primaryAction).toHaveAttribute("href", `/dashboard/members/register?organization=${primary.organizationId}`);
    expect(traffic.count(watchedPaths.overview) - delayed.overviewBefore, "primary delayed dashboard opens one overview").toBe(1);

    const documentsBeforeSwitch = dashboardDocuments.length;
    await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Switch organization/ }).click();
    await expect(page).toHaveURL(url => url.pathname === "/select-organization");
    const overviewBeforeSecondary = traffic.count(watchedPaths.overview);
    await page.getByRole("link", { name: secondary.name }).click();
    await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === secondary.organizationId);
    await expect(page.getByRole("heading", { level: 1, name: secondary.name })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Find a member" })).toBeVisible();
    await expectDashboardDeadlinesVisible(page);
    await expect(page.getByRole("heading", { name: "Cash overview" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Cash overview" })).not.toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("heading", { level: 1, name: primary.name })).toHaveCount(0);
    await expect(page.getByText(primary.name, { exact: true })).toHaveCount(0);
    await expect(page.getByText(primary.siteName, { exact: true })).toHaveCount(0);
    expect(await page.locator(`a[href*="organization=${primary.organizationId}"]`).count(), "no links remain scoped to the previous organization").toBe(0);
    expect(dashboardDocuments.length, "organization switch adds no dashboard document").toBe(documentsBeforeSwitch);
    expect(traffic.count(watchedPaths.overview) - overviewBeforeSecondary, "secondary organization opens one overview").toBe(1);

    const secondarySearch = page.getByRole("searchbox", { name: "Find a member" });
    await expect(secondarySearch).toHaveValue("");
    await secondarySearch.focus();
    await expect(secondarySearch).toBeFocused();
    await page.keyboard.type("secondary-search-probe");
    await expect(secondarySearch).toHaveValue("secondary-search-probe");
    await expect(secondarySearch).toBeFocused();
    const secondaryAction = page.getByRole("link", { name: "New member & cash", exact: true });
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
    await page.getByLabel("Email", { exact: true }).fill(JOURNEY_FIXTURES.owner.email);
    await page.getByLabel("Password", { exact: true }).fill(FIXTURE_PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Dashboard is temporarily unavailable" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Front desk" })).toHaveCount(0);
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
    await expect(page.getByRole("heading", { name: "We could not load your workspaces" })).toBeVisible();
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
        await expect(page.getByRole("heading", { name: "Credential access revoked" })).toBeVisible();
      }
      else {
        await expect(page).toHaveURL(url => url.pathname === "/dashboard" && url.searchParams.get("organization") === fixture.organizationId);
        await expect(page.getByRole("heading", { name: "Front desk" })).toBeVisible();
        await expect(page.getByRole("region", { name: "Cash overview" })).toHaveCount(0);
        if (role === "Manager") {
          await expect(page.getByRole("region", { name: "Expiring soon", exact: true })
            .getByRole("link", { name: "View all" })).toBeVisible();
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
  await expect(page.getByRole("link", { name: "Open the cash ledger" })).toBeVisible();
  const overviewBefore = traffic.count(watchedPaths.overview);
  const ledgerBefore = traffic.count(watchedPaths.ledger);
  const deadlinePage = { items: [], hasMore: false };
  traffic.responses.set(watchedPaths.overview, {
    status: 200,
    body: [workspaceLine, JSON.stringify({ upcoming: deadlinePage }), JSON.stringify({ expired: deadlinePage }), JSON.stringify({ summary: null }), ""].join("\n"),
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
  await expect(page.getByRole("link", { name: "Open the cash ledger" })).toBeVisible();
}

async function installDashboardTimingMarks(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const target = window as unknown as {
      __dashboardMarks?: {
        clickAt: number | null;