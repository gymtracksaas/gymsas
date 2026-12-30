import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CUSTOMER_API_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/customer-api.ts")).href;
const API_LIBRARY_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/")).href;

const API_AUTH_STUB = `
export async function getRequestAuth() {
  return globalThis.__checkoutProbe.auth;
}
`;

const probe = {
  auth: { user: { id: "00000000-0000-4000-8000-000000000010", email: "staff@example.test" }, accessToken: "verified-token" },
};
globalThis.__checkoutProbe = probe;

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API_PATH, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY_PATH)) {
      return { url: "test-stub:api-auth", shortCircuit: true };
    }
    if (/^\.\.\/\.\.\/(memberships|members|_lib)\/[a-z-]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    for (const name of ["contracts", "renewal-contract", "renewal-attempt", "receipt", "checkout-response"]) {
      if (specifier === `./${name}` || specifier === `../${name}`) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:api-auth") {
      return { format: "module", source: API_AUTH_STUB, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { cancelUnpaidMembership, collectCash, configureCode, correctImportedCoverage, renew, reverseCash, settleMembership } = await import("./checkout-actions.ts");
const { POST: readCheckout } = await import("./checkout-read/route.ts");
const { captureRenewalAttempt } = await import("./renewal-attempt.ts");
const { linkedReceipt, parseCheckoutRead } = await import("./checkout-response.ts");

const API_URL = "https://api.example.test";
process.env.NEXT_PUBLIC_API_URL = API_URL;

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);
const SITE_ID = id(2);
const KEY = id(30);

const site = { id: SITE_ID, name: "Centre", timezone: "Africa/Casablanca" };
const customRole = (permissions) => ({ id: id(9), name: "Front desk", permissions });

const contextFor = (organization) => Response.json({
  user: { id: id(10), email: "staff@example.test" },
  organizations: [organization],
  platformAdmin: false,
});

const calls = [];
let respond = () => {
  throw new Error("no API answer configured");
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  calls.push({ method: (init.method ?? "GET").toUpperCase(), url: String(url), body: init.body, headers: init.headers });
  return respond({ method: (init.method ?? "GET").toUpperCase(), url: String(url), signal: init.signal });
};

let organization = {
  id: ORGANIZATION_ID,
  name: "Gym",
  role: "owner",
  status: "active",
  sites: [site],
  cashPinRequired: false,
  hasCashPin: true,
};

beforeEach(() => {
  calls.length = 0;
  organization = {
    id: ORGANIZATION_ID,
    name: "Gym",
    role: "owner",
    status: "active",
    sites: [site],
    cashPinRequired: false,
    hasCashPin: true,
  };
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) return contextFor(organization);
    if (url.includes("/renewal")) {
      return Response.json({
        id: id(70),
        periodId: id(71),
        receipt: {
          membershipId: id(70),
          paymentId: id(41),
          exempt: false,
          member: { id: id(3), fullName: "Amina Idrissi", firstName: "Amina", lastName: "Idrissi", phone: "0612345678", memberCode: "124", memberNumber: "GT-000123" },
          site: { id: SITE_ID, name: "Centre" },
          plan: { id: id(60), name: "Mensuel", durationMonths: 1 },
          startDate: "2026-11-01",
          endDate: "2026-11-30",
          nextPaymentDate: "2026-11-30",
          amountMinor: "30000",
          currency: "MAD",
          recordedAt: "2026-11-01T10:30:00.000Z",
        },
      });
    }
    if (url.endsWith("/reversals")) return Response.json({ id: id(40), amountMinor: "30000", receivedAt: "2026-11-01T10:30:00.000Z", reversal: { reversedAt: "2026-11-01T11:00:00.000Z" } });
    return Response.json({ id: id(40), amountMinor: "30000", receivedAt: "2026-11-01T10:30:00.000Z", reversal: null });
  };
});

const dispatched = (fragment, method = "POST") =>
  calls.filter((call) => call.url.includes(fragment) && call.method === method);

test("cash-code setup still checks permission before sending the code", async () => {
  organization = { ...organization, role: "custom", customRole: customRole(["members.read"]) };

  const result = await configureCode(ORGANIZATION_ID, "5614", "fixture-password");
  assert.equal(result.ok, false);
  assert.match(result.message, /pas l’autorisation d’encaisser.*propriétaire de la salle/);
  assert.equal(dispatched("/payments/cash-code").length, 0);
});

test("a manager may collect cash but never reverse a receipt", async () => {
  organization = { ...organization, role: "manager" };

  const collected = await collectCash(ORGANIZATION_ID, KEY, id(50), "30000", null);
  assert.equal(collected.ok, true, "a manager collects like the API allows");
  assert.equal(dispatched("/payments").length, 1);

  const reversed = await reverseCash(ORGANIZATION_ID, KEY, id(40), "Correction test", null);
  assert.equal(reversed.ok, false);
  assert.equal(reversed.code, undefined, "a refusal decided before dispatch carries no API code");
  assert.equal(dispatched("/reversals").length, 0, "the reversal never left the server for a manager");
});

test("a custom collector may collect cash but never reverse a receipt", async () => {
  organization = {
    ...organization,
    role: "custom",
    customRole: customRole(["payments.collect", "periods.read", "memberships.read", "members.read"]),
  };

  const collected = await collectCash(ORGANIZATION_ID, KEY, id(50), "30000", "5614");
  assert.equal(collected.ok, true);
  assert.equal(dispatched("/payments").length, 1);

  const reversed = await reverseCash(ORGANIZATION_ID, KEY, id(40), "Correction test", "5614");
  assert.equal(reversed.ok, false);
  assert.equal(dispatched("/reversals").length, 0, "the reversal never left the server for a custom role");
});

test("an owner reverses a receipt under the same fresh-context rule", async () => {
  const reversed = await reverseCash(ORGANIZATION_ID, KEY, id(40), "Correction test", null);
  assert.equal(reversed.ok, true);
  const dispatches = dispatched("/reversals");
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].headers["idempotency-key"], KEY);
  assert.deepEqual(JSON.parse(dispatches[0].body), { reason: "Correction test" });
});

test("a custom role without the collect grants dispatches no collection", async () => {
  organization = { ...organization, role: "custom", customRole: customRole(["members.read"]) };

  const collected = await collectCash(ORGANIZATION_ID, KEY, id(50), "30000", null);
  assert.equal(collected.ok, false);
  assert.equal(dispatched("/payments").length, 0, "the collection never left the server");
});

test("a renewal retry under the same key replays the captured operation exactly", async () => {
  const attempt = captureRenewalAttempt({ id: id(60), price: "300.00", months: 1 }, "2026-11-01", "cash");
  assert.ok(attempt);

  const first = await renew(ORGANIZATION_ID, KEY, id(70), attempt, "5614");
  const second = await renew(ORGANIZATION_ID, KEY, id(70), attempt, "5614");
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);

  const dispatches = dispatched("/renewal");
  assert.equal(dispatches.length, 2);
  assert.equal(dispatches[0].headers["idempotency-key"], KEY);
  assert.equal(dispatches[1].headers["idempotency-key"], KEY, "the retry reuses the same idempotency key");
  assert.deepEqual(JSON.parse(dispatches[1].body), JSON.parse(dispatches[0].body),
    "the retry sends the byte-identical captured operation");
  assert.deepEqual(JSON.parse(dispatches[0].body), {
    planId: id(60),
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    price: "300.00",
    payment: "cash",
    pin: "5614",
  });
});

const laterDesk = ["members.read", "plans.read", "memberships.read", "memberships.create", "periods.read", "periods.generate"];

test("a role that cannot collect renews and settles without a payment only", async () => {
  organization = { ...organization, role: "custom", customRole: customRole(laterDesk) };
  respond = ({ url }) => url.endsWith("/v1/me/context")
    ? contextFor(organization)
    : Response.json({ id: id(70), periodId: id(71), receipt: null }, { status: 201 });
  const attempt = (payment) => captureRenewalAttempt({ id: id(60), price: "300.00", months: 1 }, "2026-11-01", payment);

  assert.deepEqual(await renew(ORGANIZATION_ID, KEY, id(69), attempt("later"), "5614"),
    { ok: true, data: { kind: "saved", id: id(70), periodId: id(71), receipt: null } });
  assert.deepEqual(await settleMembership(ORGANIZATION_ID, KEY, id(70), { price: "300.00", payment: "later" }, "5614"),
    { ok: true, data: { id: id(70), periodId: id(71), receipt: null } });
  assert.equal((await renew(ORGANIZATION_ID, KEY, id(69), attempt("cash"), null)).ok, false);
  assert.equal((await settleMembership(ORGANIZATION_ID, KEY, id(70), { price: "300.00", payment: "cash" }, null)).ok, false);

  assert.equal(dispatched("/renewal").length, 1);
  const [settlement, ...others] = dispatched("/settlement");
  assert.deepEqual(others, []);
  assert.deepEqual(JSON.parse(settlement.body), { price: "300.00", payment: "later" });
  assert.equal(settlement.headers["idempotency-key"], KEY);
});

test("a plan that changed during a renewal comes back with its new terms", async () => {
  const membershipChanged = { planId: id(60), planName: "Mensuel", price: "350.00", startDate: "2026-11-01", endDate: "2026-11-30", planActive: true };
  respond = ({ url }) => url.endsWith("/v1/me/context") ? contextFor(organization) : Response.json({ membershipChanged });
  const attempt = captureRenewalAttempt({ id: id(60), price: "300.00", months: 1 }, "2026-11-01", "later");
  assert.deepEqual(await renew(ORGANIZATION_ID, KEY, id(69), attempt, null), { ok: true, data: { kind: "changed", membershipChanged } });
});

const quote = (totalMinor, version = "a") => ({
  version: version.repeat(64), totalMinor,
  lines: [{ kind: "membership", label: "Mensuel", quantity: 1, unitMinor: totalMinor, amountMinor: totalMinor }],
});
const shown = ({ version, totalMinor, lines }) => ({
  version, totalMinor, lines: lines.map(({ kind, label, quantity, amountMinor }) => ({ kind, label, quantity, amountMinor })),
});

test("each payment sends the version of the detail the person saw", async () => {
  const { version } = quote("30000");
  const attempt = captureRenewalAttempt({ id: id(60), price: "300.00", months: 1, quote: quote("30000") }, "2026-11-01", "cash");
  await renew(ORGANIZATION_ID, KEY, id(70), attempt, null);
  await collectCash(ORGANIZATION_ID, KEY, id(50), "30000", "5614", version);
  await settleMembership(ORGANIZATION_ID, KEY, id(70), { price: "300.00", payment: "cash", quoteVersion: version }, null);
  const [renewal] = dispatched("/renewal");
  const [settlement] = dispatched("/settlement");
  const [collection] = dispatched("/payments");
  assert.equal(JSON.parse(renewal.body).quoteVersion, version);
  assert.equal(JSON.parse(settlement.body).quoteVersion, version);
  assert.deepEqual(JSON.parse(collection.body), { periodId: id(50), amountMinor: "30000", quoteVersion: version, pin: "5614" });
});

test("each payment sends the changed price beside the normal one in its single request", async () => {
  const priceChange = { price: "250.00", reason: "Famille du coach" };
  const attempt = captureRenewalAttempt({ id: id(60), price: "300.00", months: 1 }, "2026-11-01", "cash", priceChange);
  await renew(ORGANIZATION_ID, KEY, id(70), attempt, null);
  await collectCash(ORGANIZATION_ID, KEY, id(50), "30000", null, undefined, priceChange);
  await settleMembership(ORGANIZATION_ID, KEY, id(70), { price: "300.00", payment: "cash", priceChange }, null);
  for (const path of ["/renewal", "/settlement", "/payments"]) {
    const requests = dispatched(path);
    assert.equal(requests.length, 1, path);
    assert.deepEqual(JSON.parse(requests[0].body).priceChange, priceChange, path);
  }
  assert.deepEqual(JSON.parse(dispatched("/payments")[0].body), { periodId: id(50), amountMinor: "30000", priceChange });
});

test("a paid period opens its receipt with both prices", () => {
  const priceChange = { originalMinor: "30000", finalMinor: "25000" };
  const data = linkedReceipt({ id: id(41), amountMinor: "25000", receivedAt: "2026-11-01T10:30:00.000Z", reversed: false, site, priceChange }, id(41), site.timezone);
  assert.deepEqual(data.priceChange, priceChange);
  const period = { timeZone: site.timezone, amount: "30000", from: "2026-11-01", until: "2026-12-01", paymentId: id(41), state: "paid" };
  assert.deepEqual(parseCheckoutRead({ ok: true, kind: "cash", period, receipt: { ok: true, data } }).receipt.data, data);
});

test("a detail that changed comes back with its new lines and nothing is reported as saved", async () => {
  const quoteChanged = { siteId: SITE_ID, startDate: "2026-11-01", endDate: "2026-11-30", quote: quote("35000", "b") };
  respond = ({ url }) => url.endsWith("/v1/me/context") ? contextFor(organization) : Response.json({ quoteChanged });
  const expected = { ...quoteChanged, quote: shown(quoteChanged.quote), siteName: "Centre" };
  const answers = [
    await collectCash(ORGANIZATION_ID, KEY, id(50), "30000", null, quote("30000").version),
    await settleMembership(ORGANIZATION_ID, KEY, id(70), { price: "300.00", payment: "cash", quoteVersion: quote("30000").version }, null),
  ];
  for (const answer of answers) {
    assert.equal(answer.ok, false);
    assert.equal(answer.uncertain, undefined);
    assert.deepEqual(answer.quoteChange, expected);
  }

  const membershipChanged = { planId: id(60), planName: "Mensuel", price: "300.00", startDate: "2026-11-01", endDate: "2026-11-30",
    planActive: true, siteId: SITE_ID, quote: quote("30000", "c") };
  respond = ({ url }) => url.endsWith("/v1/me/context") ? contextFor(organization) : Response.json({ membershipChanged });
  const attempt = captureRenewalAttempt({ id: id(60), price: "300.00", months: 1, quote: quote("30000") }, "2026-11-01", "later");
  assert.deepEqual(await renew(ORGANIZATION_ID, KEY, id(69), attempt, null),
    { ok: true, data: { kind: "changed", membershipChanged: { ...membershipChanged, quote: shown(membershipChanged.quote), siteName: "Centre" } } });
});

test("the popup receives the lines with the period it already reads", async () => {
  respond = ({ url }) => url.endsWith("/v1/me/context") ? contextFor(organization) : Response.json({ period: {
    id: id(70), timezone: "Africa/Casablanca", priceMinor: "20000", startsOn: "2026-12-01", endsOnExclusive: "2027-01-01", paymentId: null, state: "unpaid",
  }, receipt: null, quote: quote("20000") });
  const response = await readCheckout(new Request("https://web.example.test/dashboard/deadlines/checkout-read", {
    method: "POST", body: JSON.stringify({ organizationId: ORGANIZATION_ID, kind: "cash", id: id(70) }),
  }));
  assert.deepEqual(parseCheckoutRead(await response.json()).quote, shown(quote("20000")));
  assert.equal(calls.filter(({ url }) => !url.endsWith("/v1/me/context")).length, 1);
});

test("only the owner cancels an unpaid membership, with a reason", async () => {
  respond = ({ url }) => url.endsWith("/v1/me/context") ? contextFor(organization) : Response.json({ id: id(70), status: "cancelled" });
  assert.deepEqual(await cancelUnpaidMembership(ORGANIZATION_ID, KEY, id(70), "  Erreur de saisie "),
    { ok: true, data: { id: id(70), status: "cancelled" } });
  assert.deepEqual(JSON.parse(dispatched("/cancel-unpaid")[0].body), { reason: "Erreur de saisie" });
  assert.equal((await cancelUnpaidMembership(ORGANIZATION_ID, KEY, id(70), "   ")).ok, false);
  organization = { ...organization, role: "manager" };
  assert.equal((await cancelUnpaidMembership(ORGANIZATION_ID, KEY, id(70), "Erreur")).ok, false);
  assert.equal(dispatched("/cancel-unpaid").length, 1);
});

test("only the owner corrects one imported date, with a trimmed reason", async () => {
  respond = ({ url }) => url.endsWith("/v1/me/context") ? contextFor(organization) : Response.json({ id: id(70), endDate: "2026-12-20" });
  assert.deepEqual(await correctImportedCoverage(ORGANIZATION_ID, KEY, id(70), "2026-12-31", "2026-12-20", "  Date du papier  "),
    { ok: true, data: { id: id(70), endDate: "2026-12-20" } });
  const [dispatch] = dispatched("/correct-import");
  assert.equal(dispatch.headers["idempotency-key"], KEY);
  assert.deepEqual(JSON.parse(dispatch.body), { expectedEndDate: "2026-12-31", endDate: "2026-12-20", reason: "Date du papier" });
  for (const [membershipId, expectedEndDate, endDate, reason] of [
    [id(70), "2026-02-30", "2026-12-20", "Date du papier"],
    [id(70), "2026-12-31", "2026-12-20", "   "],
    [id(70), "2026-12-31", "2026-12-20", "x".repeat(501)],
    ["bad", "2026-12-31", "2026-12-20", "Date du papier"],
  ]) assert.equal((await correctImportedCoverage(ORGANIZATION_ID, KEY, membershipId, expectedEndDate, endDate, reason)).ok, false);
  assert.equal(dispatched("/correct-import").length, 1);
  organization = { ...organization, role: "manager" };
  assert.equal((await correctImportedCoverage(ORGANIZATION_ID, KEY, id(70), "2026-12-31", "2026-12-20", "Date du papier")).ok, false);
  assert.equal(dispatched("/correct-import").length, 1, "a manager never dispatches a correction");
});

test("cash confirmations and renewal receipts carry the time formatted by the web server", async () => {
  respond = ({ url }) => url.endsWith("/v1/me/context")
    ? contextFor(organization)
    : Response.json({ id: id(40), amountMinor: "30000", receivedAt: "2026-12-31T23:30:00.000Z", collectedSiteId: SITE_ID, reversal: null });
  const collected = await collectCash(ORGANIZATION_ID, KEY, id(50), "30000", null);
  assert.equal(collected.ok, true);
  assert.match(collected.data.receivedAtText, /31\/12\/2026.*23:30:00/);

  respond = ({ url }) => url.endsWith("/v1/me/context")
    ? contextFor(organization)
    : Response.json({ id: id(70), periodId: id(71), receipt: {
      membershipId: id(70), paymentId: id(41), exempt: false,
      member: { id: id(3), fullName: "Amina Idrissi", firstName: "Amina", lastName: "Idrissi", phone: null, memberCode: "124", memberNumber: "GT-000123" },
      site: { id: SITE_ID, name: "Centre" }, plan: { id: id(60), name: "Mensuel", durationMonths: 1 },
      startDate: "2026-12-31", endDate: "2027-01-30", nextPaymentDate: "2027-01-30",
      amountMinor: "30000", currency: "MAD", recordedAt: "2026-12-31T23:30:00.000Z",
    } });
  const attempt = captureRenewalAttempt({ id: id(60), price: "300.00", months: 1 }, "2026-12-31", "cash");
  const renewed = await renew(ORGANIZATION_ID, KEY, id(70), attempt, null);
  assert.equal(renewed.ok, true);
  assert.equal(renewed.data.receipt.recordedAtText, collected.data.receivedAtText);
});

after(() => {
  globalThis.fetch = realFetch;
});

test("a checkout read returns period and receipt privately from one verified context", async () => {
  organization = { ...organization, role: "custom", customRole: customRole(["periods.read", "payments.read"]) };
  let receiptId = id(72);
  const periodId = id(70);
  const paymentId = id(72);
  respond = ({ url }) => {
    if (url.endsWith("/v1/me/context")) return contextFor(organization);
    if (url.endsWith("/membership-periods/" + periodId + "/checkout")) return Response.json({ period: {
      id: periodId, timezone: "America/New_York", priceMinor: "10000", startsOn: "2026-12-01", endsOnExclusive: "2027-01-01",
      paymentId, state: "paid",
    }, receipt: receiptId === null ? null : {
      id: receiptId, amountMinor: "10000", receivedAt: "2026-12-01T11:00:00Z", reversed: false,
    } });
    throw Error("Unexpected API request");
  };
  const checkoutRequest = () => new Request("https://web.example.test/dashboard/deadlines/checkout-read", {
    method: "POST", body: JSON.stringify({ organizationId: ORGANIZATION_ID, kind: "cash", id: periodId }),
  });
  const response = await readCheckout(checkoutRequest());
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  const read = await response.json();
  assert.equal(calls.length, 2);
  assert.equal(read.period.paymentId, paymentId);
  assert.equal(read.period.timeZone, "America/New_York");
  assert.equal(read.receipt.data.id, paymentId);
  assert.match(read.receipt.data.receivedAtText, /01\/12\/2026.*06:00:00/);
  assert.equal(parseCheckoutRead(read).receipt.data.receivedAtText, read.receipt.data.receivedAtText);
  assert.equal(calls.filter(({ url }) => url.endsWith("/v1/me/context")).length, 1);
  assert.ok(calls.every(({ method }) => method === "GET"));

  receiptId = id(73);
  const mismatched = await (await readCheckout(checkoutRequest())).json();
  assert.equal(mismatched.receipt.ok, false);

  receiptId = null;
  const unavailable = await (await readCheckout(checkoutRequest())).json();
  assert.deepEqual(unavailable.period, read.period);
  assert.equal(unavailable.receipt.ok, false);
  assert.match(unavailable.receipt.message, /Reçu indisponible/);
});


test("the receipt of a collected payment takes one membership read and needs the plan right", async () => {
  const membershipId = id(80);
  const cashier = ["payments.collect", "periods.read", "memberships.read", "members.read"];
  const granted = { access: "granted", id: id(60), organizationId: ORGANIZATION_ID, name: "Mensuel", price: "250.00", currency: "MAD", durationMonths: 1 };
  let plan = granted;
  respond = ({ url }) => url.endsWith("/v1/me/context") ? contextFor(organization) : Response.json({
    id: membershipId, organizationId: ORGANIZATION_ID, siteId: SITE_ID, startDate: "2026-11-01", endDate: "2026-11-30",
    relations: { member: { access: "granted", id: id(3), organizationId: ORGANIZATION_ID, siteId: SITE_ID, firstName: "Amina", lastName: "Idrissi" }, plan },
  });
  const read = async () => {
    calls.length = 0;
    const response = await readCheckout(new Request("https://web.example.test/dashboard/deadlines/checkout-read", {
      method: "POST", body: JSON.stringify({ organizationId: ORGANIZATION_ID, kind: "receipt", id: membershipId }),
    }));
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    return parseCheckoutRead(await response.json());
  };
  const businessReads = () => calls.filter(({ url }) => !url.endsWith("/v1/me/context")).map(({ url }) => url.replace(API_URL, ""));

  organization = { ...organization, role: "custom", customRole: customRole([...cashier, "plans.read"]) };
  assert.deepEqual(await read(), { ok: true, kind: "receipt", membership: {
    membershipId, siteId: SITE_ID, member: { id: id(3), fullName: "Amina Idrissi", firstName: "Amina", lastName: "Idrissi" },
    plan: { id: id(60), name: "Mensuel", durationMonths: 1 }, startDate: "2026-11-01", endDate: "2026-11-30",
  } });
  assert.deepEqual(businessReads(), [`/memberships/${membershipId}?include=relations`]);

  plan = { access: "denied" };
  const planRefused = await read();
  plan = granted;
  organization = { ...organization, customRole: customRole(["members.read", "memberships.read", "plans.read"]) };
  const collectRefused = await read();
  for (const refused of [planRefused, collectRefused]) {
    assert.equal(refused.ok, false);
    assert.doesNotMatch(JSON.stringify(refused), /Amina|Mensuel|2026-11/, "a refused receipt names nothing");
  }
});

test("closing a checkout read cancels the upstream request before it can load a receipt", async () => {
  const controller = new AbortController();
  const entered = Promise.withResolvers();
  respond = ({ url, signal }) => {
    if (url.endsWith("/v1/me/context")) return contextFor(organization);
    entered.resolve();
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  const response = readCheckout(new Request("https://web.example.test/dashboard/deadlines/checkout-read", {
    method: "POST",
    body: JSON.stringify({ organizationId: ORGANIZATION_ID, kind: "cash", id: id(70) }),
    signal: controller.signal,
  }));
  await entered.promise;
  controller.abort();
  assert.equal((await (await response).json()).ok, false);
  assert.equal(calls.filter((call) => !call.url.endsWith("/v1/me/context")).length, 1, "the receipt read never starts");
});

test("an old receipt shows the name and time of the site that collected it", async () => {
  const receipt = { id: id(72), amountMinor: "10000", receivedAt: "2026-12-01T11:00:00Z", reversed: false };
  const read = async (saved) => {
    respond = ({ url }) => url.endsWith("/v1/me/context") ? contextFor(organization) : Response.json({ period: {
      id: id(70), timezone: "Africa/Casablanca", priceMinor: "10000", startsOn: "2026-12-01", endsOnExclusive: "2027-01-01", paymentId: id(72), state: "paid",
    }, receipt: saved });
    const response = await readCheckout(new Request("https://web.example.test/dashboard/deadlines/checkout-read", {
      method: "POST", body: JSON.stringify({ organizationId: ORGANIZATION_ID, kind: "cash", id: id(70) }),
    }));
    return parseCheckoutRead(await response.json()).receipt.data;
  };
  const moved = await read({ ...receipt, site: { id: id(8), name: "New York", timezone: "America/New_York" } });
  assert.deepEqual(moved.site, { id: id(8), name: "New York" });
  assert.match(moved.receivedAtText, /06:00:00/);
  const previousApi = await read(receipt);
  assert.equal(previousApi.site, undefined);
  assert.ok(previousApi.receivedAtText);
});

test("a repeated collection names the hidden site that collected", async () => {
  respond = ({ url }) => url.endsWith("/v1/me/context") ? contextFor(organization) : Response.json({
    id: id(40), amountMinor: "30000", receivedAt: "2026-12-01T11:00:00Z", reversal: null, collectedSiteId: id(8), memberId: null, membershipId: null, periodState: null,
    receiptDetails: { siteName: "New York", timezone: "America/New_York", memberCode: "124", firstName: "Amina", lastName: "Idrissi", periodStart: "2026-12-01", periodEnd: "2026-12-31" },
  });
  const collected = await collectCash(ORGANIZATION_ID, KEY, id(50), "30000", null);
  assert.deepEqual(collected.data.site, { id: id(8), name: "New York" });
  assert.match(collected.data.receivedAtText, /06:00:00/);
});

test("collecting, renewing or opening a payment for a member who left never asks to retry", async () => {
  respond = ({ url }) => url.endsWith("/v1/me/context") ? contextFor(organization) : Response.json({ code: "NOT_FOUND", message: "refused" }, { status: 404 });
  const attempt = captureRenewalAttempt({ id: id(60), price: "300.00", months: 1 }, "2026-11-01", "cash");
  for (const refused of [await collectCash(ORGANIZATION_ID, KEY, id(50), "30000", null), await renew(ORGANIZATION_ID, KEY, id(70), attempt, null)]) {
    assert.equal(refused.message, "Ce membre n’est plus accessible depuis vos sites. Rien n’a été enregistré.");
    assert.equal(refused.uncertain, undefined);
  }
  const read = parseCheckoutRead(await (await readCheckout(new Request("https://web.example.test/dashboard/deadlines/checkout-read", {
    method: "POST", body: JSON.stringify({ organizationId: ORGANIZATION_ID, kind: "cash", id: id(70) }),
  }))).json());
  assert.deepEqual(read, { ok: false, message: "Ce membre n’est plus accessible depuis vos sites.", failure: "not-found" });
});

test("a paid period with an offer opens its receipt with the offer name", () => {
  const row = { id: id(41), amountMinor: "25000", receivedAt: "2026-11-01T10:30:00.000Z", reversed: false, site, offer: { name: "Rentrée", originalMinor: "30000" } };
  const data = linkedReceipt(row, id(41), site.timezone);
  assert.deepEqual(data.priceChange, { originalMinor: "30000", finalMinor: "25000", offerName: "Rentrée" });
  const period = { timeZone: site.timezone, amount: "25000", from: "2026-11-01", until: "2026-12-01", paymentId: id(41), state: "paid" };
  assert.deepEqual(parseCheckoutRead({ ok: true, kind: "cash", period, receipt: { ok: true, data } }).receipt.data, data);
});
