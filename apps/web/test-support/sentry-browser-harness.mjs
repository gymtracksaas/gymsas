import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";
import { bundleBrowserEntry } from "./component-browser.mjs";
import { isExactOrigin } from "./url-match.mjs";

export const SECRETS = {
  memberId: "8c1f9f0e-4b5a-4c1e-9f3e-2d7a1b6c0e55",
  planId: "11111111-2222-4333-8444-555555555555",
  name: "Fatima Zahra Benali",
  email: "fatima.benali@example.test",
  phone: "0612345678",
  pin: "PIN-4321",
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJQUklWQVRFIn0.c2lnbmF0dXJl",
  cookie: "PRIVATE-cookie-value",
  search: "PRIVATE-search-query",
  fragment: "PRIVATE-fragment-token",
};

export const ENABLED_ENV = {
  NODE_ENV: "test",
  NEXT_PUBLIC_TELEMETRY_ALLOWED: "true", NEXT_PUBLIC_TELEMETRY_ENVIRONMENT: "preproduction",
  NEXT_PUBLIC_TELEMETRY_RELEASE: "a".repeat(40), NEXT_PUBLIC_SENTRY_ENABLED: "true",
  NEXT_PUBLIC_SENTRY_DSN: "https://abc@o123.ingest.de.sentry.io/123",
};

let chunksPromise;
function debugIdFor(index) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

async function chunks() {
  chunksPromise ??= bundleBrowserEntry("test-support/sentry-browser.fixture.ts").then((output) => new Map([...output].map(([path, code], index) => [
    path,
    `(()=>{try{const g=globalThis;g._sentryDebugIds=g._sentryDebugIds||{};g._sentryDebugIds[new Error().stack]="${debugIdFor(index + 1)}"}catch{}})();\n${code}`,
  ])));
  return chunksPromise;
}

export const DEBUG_IDS = new Set(Array.from({ length: 16 }, (_, index) => debugIdFor(index + 1)));

function parseEnvelope(body) {
  const [header, ...lines] = body.split("\n").filter(Boolean);
  const items = [];
  for (let index = 0; index < lines.length; index += 2) items.push([JSON.parse(lines[index]), JSON.parse(lines[index + 1])]);
  return { header: JSON.parse(header), items };
}

export async function sentryPage(t, env, { viewport = { width: 1280, height: 720 }, sdkStatus = 200, holdSdk = false } = {}) {
  const code = await chunks();
  let releaseSdk;
  const sdkHeld = holdSdk ? new Promise((resolve) => { releaseSdk = resolve; }) : Promise.resolve();
  const server = createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    res.setHeader("Referrer-Policy", "no-referrer");
    if (code.has(path)) {
      if (path.startsWith("/sentry-browser-")) {
        await sdkHeld;
        if (sdkStatus !== 200) { res.statusCode = sdkStatus; return res.end(); }
      }
      res.setHeader("Content-Type", "text/javascript");
      return res.end(code.get(path));
    }
    if (path.startsWith("/dashboard/memberships/member-search") || path === "/healthz") {
      res.setHeader("Content-Type", "application/json");
      return res.end("[]");
    }
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body>
<script>globalThis.process={env:${JSON.stringify(env)}};localStorage.setItem("member","${SECRETS.email}")</script>
<h1 id="member-${SECRETS.memberId}" style="font-size:56px">${SECRETS.name} ${SECRETS.email} ${SECRETS.phone}</h1>
<div id="slot"></div><button id="pay-${SECRETS.memberId}" aria-label="${SECRETS.name}">Collect ${SECRETS.pin}</button><p>${SECRETS.name}</p>
<script>document.querySelector("button").addEventListener("click",()=>{const s=performance.now();while(performance.now()-s<150){}})</script>
<script type="module" src="/sentry-browser.fixture.js"></script></body></html>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport });
  await context.addCookies([{ name: "sb-synthetic-auth-token", value: SECRETS.cookie, url: origin }]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const envelopes = [];
  const outgoing = [];
  const scripts = [];
  page.on("request", (request) => {
    if (isExactOrigin(request.url(), origin) && request.resourceType() === "script") scripts.push(new URL(request.url()).pathname);
  });
  await context.route("**/*", async (route) => {
    const request = route.request();
    outgoing.push({ url: request.url(), headers: request.headers() });
    if (isExactOrigin(request.url(), origin)) return route.continue();
    if (new URL(request.url()).hostname === "o123.ingest.de.sentry.io") {
      assert.equal(request.headers().referer, undefined);
      envelopes.push({ url: request.url(), body: request.postData() ?? "", ...parseEnvelope(request.postData() ?? "") });
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.goto(`${origin}/dashboard/members/${SECRETS.memberId}?q=${encodeURIComponent(SECRETS.search)}&phone=${SECRETS.phone}#token=${SECRETS.fragment}`);
  await page.waitForFunction(() => typeof window.onRouterTransitionStart === "function");
  return {
    page, origin, envelopes, outgoing, scripts, pageErrors, releaseSdk,
    items: (type) => envelopes.flatMap((envelope) => envelope.items.filter(([header]) => header.type === type).map(([, payload]) => payload)),
    async callApis() {
      await page.evaluate(async ({ jwt, search }) => {
        await fetch(`https://api.gymtrack.test/v1/members?q=${search}`, { headers: { Authorization: `Bearer ${jwt}` } });
        await fetch(`/dashboard/memberships/member-search?q=${search}`);
        await fetch("/healthz");
      }, SECRETS);
    },
    async navigate() {
      await page.evaluate((planId) => {
        const href = `/dashboard/plans/${planId}?tab=PRIVATE#frag`;
        window.onRouterTransitionStart(href, "push");
        history.pushState({}, "", href);
      }, SECRETS.planId);
    },
    async hide() {
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("pagehide"));
      });
    },
  };
}

export async function settle(page, ms = 1500) {
  await page.evaluate((delay) => new Promise((resolve) => setTimeout(resolve, delay)), ms);
}

export function assertNoLeaks(envelopes) {
  const serialized = envelopes.map((envelope) => envelope.body).join("\n");
  for (const [label, value] of Object.entries(SECRETS)) assert.equal(serialized.includes(value), false, `${label} leaked`);
  for (const planted of ["127.0.0.1", "HeadlessChrome", "Mozilla/", "Bearer", "sb-synthetic", "body >", "#token", "?q="]) {
    assert.equal(serialized.includes(planted), false, `${planted} leaked`);
  }
  for (const uuid of serialized.match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/gi) ?? []) {
    assert.ok(DEBUG_IDS.has(uuid), `non-Debug-ID UUID ${uuid} leaked`);
  }
}

export function assertNoPropagation(outgoing, origin) {
  for (const { url, headers } of outgoing) {
    if (new URL(url).hostname === "o123.ingest.de.sentry.io" || url.startsWith(`${origin}/sentry`) || url === `${origin}/`) continue;
    for (const header of ["sentry-trace", "baggage", "traceparent", "tracestate"]) assert.equal(headers[header], undefined, `${header} on ${url}`);
  }
}
