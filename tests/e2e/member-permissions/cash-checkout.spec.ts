import { randomUUID } from "node:crypto";
import { captureProofScreenshot } from "../proof-screenshot.ts";
import { expect, noCustomActionsTest as test } from "./journey-fixtures.ts";
import { signIn, signOut } from "./browser-steps.ts";
import { FIXTURE_PASSWORD } from "./local-auth-server.ts";
import { JOURNEY_FIXTURES, LOCAL_API_URL, journeyTemplatePort, startMemberAcceptanceHarness } from "./local-harness.ts";

const siteToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date());
const frenchDate = (value: string) => value.split("-").reverse().join("/");
function renewalEnd(start: string) {
  const date = new Date(start + "T00:00:00Z");
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 2, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()) - 1);
  return date.toISOString().slice(0, 10);
}

const activePlanPath = "/membership-plans?limit=100&offset=0&isActive=true";
type RegistrationTraffic = { planRequests: string[]; registrationPosts: number; failCatalog: boolean };
const registrationTest = test.extend<{}, { traffic: RegistrationTraffic }>({
  traffic: [{ planRequests: [], registrationPosts: 0, failCatalog: false }, { scope: "worker" }],
  acceptance: [async ({ activatedActions, traffic }, use) => {
    const acceptance = await startMemberAcceptanceHarness(activatedActions, {
      templatePort: journeyTemplatePort(),
      webApiResponseStatus: ({ method, path }) => {
        if (method === "POST" && path === "/members/register-and-collect") traffic.registrationPosts += 1;
        if (method === "GET" && (path === "/membership-plans" || path.startsWith("/membership-plans?"))) {
          traffic.planRequests.push(path);
          if (path === activePlanPath && traffic.failCatalog) return 503;
        }
      },
    });
    try {
      await use(acceptance);
    } finally {
      await acceptance.stop();
    }
  }, { scope: "worker", timeout: 300_000 }],
});

registrationTest("cash registration explains unavailable plans before asking for member details", async ({ page, acceptance, traffic }, testInfo) => {
  const { harness } = acceptance;
  const { owner, manager } = JOURNEY_FIXTURES;
  const organization = randomUUID();
  const site = randomUUID();
  const secondSite = randomUUID();
  const managerMembership = randomUUID();
  const plan = randomUUID();
  const registerPath = `/dashboard/members/register?organization=${organization}`;
  harness.adminSql(`
    INSERT INTO app.organizations(id, name, slug, status) VALUES ('${organization}', 'Registration test', 'registration-${organization}', 'active');
    INSERT INTO app.staff_memberships(organization_id, auth_user_id, role) VALUES ('${organization}', '${owner.userId}', 'owner');
    INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role) VALUES ('${managerMembership}', '${organization}', '${manager.userId}', 'manager');
    INSERT INTO app.sites(id, organization_id, name, timezone) VALUES ('${site}', '${organization}', 'Registration site', 'Africa/Casablanca');
    INSERT INTO app.sites(id, organization_id, name, timezone) VALUES ('${secondSite}', '${organization}', 'Second registration site', 'Africa/Casablanca');
    INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id) VALUES ('${organization}', '${managerMembership}', '${site}');
  `);

  await signIn(page, manager);
  const planRequestsBeforeRegistration = traffic.planRequests.length;
  await page.goto(registerPath);
  await expect(page.getByRole("heading", { name: "Register a member & collect cash" })).toBeVisible();
  await test.step("show the staff plan blocker before personal information", async () => {
    await captureProofScreenshot(page, testInfo, "staff-without-active-plans");
    await expect(page.getByRole("heading", { name: "No active membership plans" }), "the plan blocker appears before personal information").toBeVisible();
  });
  await expect(page.getByText("Ask an owner to add or reactivate a plan", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to Plans" })).toHaveCount(0);
  await expect(page.getByLabel("First name", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Confirm Cash Received" })).toHaveCount(0);
  expect(traffic.planRequests.slice(planRequestsBeforeRegistration), "the blocked navigation makes one active plan request").toEqual([activePlanPath]);
  expect(traffic.registrationPosts, "the blocked Staff flow sends no registration mutation").toBe(0);
  expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);

  await signOut(page);
  await expect(page).toHaveURL(/\/$/);
  harness.adminSql(`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, is_active)
    VALUES ('${plan}', '${organization}', 'Monthly', 1, 300, false);`);
  await signIn(page, owner);
  await page.goto(registerPath);
  await expect(page.getByRole("heading", { name: "No active membership plans" })).toBeVisible();
  await captureProofScreenshot(page, testInfo, "owner-with-inactive-plan");
  await page.getByRole("link", { name: "Go to Plans" }).click();
  await expect(page).toHaveURL(`/dashboard/plans?organization=${organization}`);
  await expect(page.getByRole("heading", { name: "Membership plans" })).toBeVisible();

  traffic.failCatalog = true;
  await page.goto(registerPath);
  await expect(page.getByRole("heading", { name: "Members are unavailable" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No active membership plans" })).toHaveCount(0);
  traffic.failCatalog = false;

  harness.adminSql(`UPDATE app.membership_plans SET is_active=true WHERE id='${plan}';`);
  const planRequestsBeforeOwnerRegistration = traffic.planRequests.length;
  await page.goto(registerPath);
  await page.getByLabel("Site", { exact: true }).selectOption(site);
  await page.getByLabel("Plan", { exact: true }).selectOption(plan);
  expect(traffic.planRequests.slice(planRequestsBeforeOwnerRegistration), "changing site uses the already loaded plan catalog").toEqual([activePlanPath]);
  await page.getByLabel("First name", { exact: true }).fill("Test");
  await page.getByLabel("Last name", { exact: true }).fill("Registration");
  harness.adminSql(`UPDATE app.membership_plans SET is_active=false WHERE id='${plan}';`);
  await page.getByRole("button", { name: "Confirm Cash Received" }).click();
  await expect(page.getByRole("alert").filter({
    hasText: "This registration conflicts with the current member or plan records.",
  })).toBeVisible();
  expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(0);
  expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);

  harness.adminSql(`UPDATE app.membership_plans SET is_active=true WHERE id='${plan}';`);
  await page.getByRole("button", { name: "Confirm Cash Received" }).click();
  await expect(page.getByRole("link", { name: "Open the member record" })).toBeVisible();
  expect(traffic.registrationPosts).toBe(2);
  expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
});

test("Owner confirms cash with a personal code, corrects a receipt and renews once", async ({ page, request, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const { harness, auth } = acceptance;
  const org = randomUUID(), site = randomUUID(), member = randomUUID(), plan = randomUUID(), membership = randomUUID(), period = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Cash test','cash-${org}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES ('${org}','${owner.userId}','owner');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Cash site','Africa/Casablanca');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES ('${member}','${org}','${site}','Cash','Member');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,300);
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${org}','${site}','${member}','${plan}','2020-01-01','2020-01-31');
    INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES ('${period}','${org}','${site}','${member}','${membership}','2020-01-01','2020-02-01','2020-01-01',30000);`);
  const headers = { authorization: "Bearer " + auth.tokenFor(owner), "x-organization-id": org };
  const post = (path: string, data: object, key = randomUUID(), scope = headers) =>
    request.post(LOCAL_API_URL + path, { headers: { ...scope, "idempotency-key": key }, data });
  const patch = (path: string, data: object, scope = headers) =>
    request.patch(LOCAL_API_URL + path, { headers: scope, data });
  const pin = "5614";
  const sale = { periodId: period, amountMinor: "30000", pin };
  try {
    await signIn(page, owner);
    await page.goto("/dashboard/deadlines?organization=" + org + "&view=overdue");
    const row = page.getByRole("row").filter({ hasText: "01/01/2020" });
    await expect(row).toBeVisible();
    expect((await post("/payments/cash-code", { pin, password: "incorrect-password" })).status()).toBe(403);
    expect((await patch("/payments/cash-pin-policy", { cashPinRequired: true })).status()).toBe(200);
    const manager = JOURNEY_FIXTURES.manager;
    expect((await patch("/payments/cash-pin-policy", { cashPinRequired: false },
      { authorization: "Bearer " + auth.tokenFor(manager), "x-organization-id": manager.organizationId })).status()).toBe(403);
    await page.getByRole("button", { name: "Mon code de caisse" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Mot de passe Gymtrack").fill(FIXTURE_PASSWORD);
    await dialog.getByLabel("Nouveau code à 4 chiffres").fill(pin);
    await dialog.getByLabel("Confirmer le nouveau code").fill(pin);
    await dialog.getByRole("button", { name: "Enregistrer mon code" }).click();
    await expect(dialog.getByText("Votre code de caisse a été enregistré.")).toBeVisible();
    await dialog.getByRole("button", { name: "Fermer" }).click();
    expect((await post("/payments/cash-code", { pin: "1111", password: "incorrect-password" })).status()).toBe(403);
    expect(harness.queryRows(`SELECT verifier FROM private.staff_cash_pin_verifiers
      WHERE organization_id='${org}' AND auth_user_id='${owner.userId}'`)).toHaveLength(1);
    for (let i = 1; i <= 5; i++) {
      expect((await post("/payments", { ...sale, pin: "0000" })).status()).toBe(i === 5 ? 429 : 403);
    }
    expect((await post("/payments", sale)).status()).toBe(429);
    expect(harness.queryRows(`SELECT id FROM app.payments WHERE membership_period_id='${period}'`)).toHaveLength(0);
    harness.adminSql(`UPDATE private.staff_cash_pins SET blocked_until=now()-interval '1 second'
      WHERE organization_id='${org}' AND auth_user_id='${owner.userId}'`);
    expect((await post("/payments", sale, randomUUID(), { authorization: "Bearer " + auth.tokenFor(manager), "x-organization-id": manager.organizationId })).status()).toBe(404);
    expect((await post("/payments", sale, randomUUID(), { ...headers, "x-organization-id": owner.organizationId })).status()).toBe(404);
    expect((await post("/payments", { ...sale, amountMinor: "100" })).status()).toBe(409);
    await page.reload();
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Renouveler" }).click();
    const startInput = dialog.getByLabel("Date de début");
    const start = await startInput.inputValue();
    expect(start).toBe(siteToday());
    await dialog.getByLabel("Code de caisse", { exact: true }).fill(pin);
    await dialog.getByRole("button", { name: "Confirmer le renouvellement" }).click();
    await expect(dialog.getByText(/Abonnement renouvelé du/)).toBeVisible();
    const end = renewalEnd(start);
    await expect(dialog.getByText(new RegExp(frenchDate(start) + " au " + frenchDate(end)))).toBeVisible();
    await expect(dialog.getByText("Reçu d’encaissement")).toBeVisible();
    await dialog.getByRole("button", { name: "Fermer" }).click();
    expect((await post("/membership-deadlines/" + membership + "/renewal",
      { planId: plan, startDate: start, endDate: end, price: "300.00", collectCash: true, pin })).status()).toBe(201);
    expect((await post("/membership-deadlines/" + membership + "/renewal",
      { planId: plan, startDate: "2020-02-01", endDate: "2020-02-29", price: "300.00", collectCash: true, pin })).status()).toBe(409);
    expect(harness.queryRows(`SELECT id FROM app.memberships WHERE customer_id='${member}'`)).toHaveLength(2);
    await row.getByRole("checkbox", { name: "Payé" }).click();
    await dialog.getByLabel("Code de caisse", { exact: true }).fill(pin);
    await dialog.getByRole("button", { name: "Confirmer les 300,00 MAD" }).click();
    await expect(dialog.getByText("Paiement enregistré.")).toBeVisible();
    const receipts = harness.queryRows(`SELECT id FROM app.payments WHERE membership_period_id='${period}'`);
    expect(receipts).toHaveLength(1);
    await dialog.getByRole("button", { name: "Fermer" }).click();
    await expect(row).toHaveCount(0);
    expect((await post("/payments", sale)).status()).toBe(409);
    const correction = "/payments/" + receipts[0]!.id + "/reversals";
    const retry = randomUUID();
    for (const result of await Promise.all([post(correction, { pin, reason: "Correction test" }, retry), post(correction, { pin, reason: "Correction test" }, retry)])) {
      expect(result.status()).toBe(201);
    }
    const key = randomUUID();
    const [first, second] = await Promise.all([post("/payments", sale, key), post("/payments", sale, key)]);
    expect(first.status()).toBe(201);
    expect(second.status()).toBe(201);
    expect((await first.json()).id).toBe((await second.json()).id);
    expect(harness.queryRows(`SELECT id FROM app.period_settlements WHERE membership_period_id='${period}'`)).toHaveLength(1);
    const ownerMembership = harness.queryRows(`SELECT id FROM app.staff_memberships WHERE organization_id='${org}' AND auth_user_id='${owner.userId}'`);
    expect((await post("/staff/" + ownerMembership[0]!.id + "/cash-pin/reset", {})).status()).toBe(200);
    expect(harness.queryRows(`SELECT failures FROM private.staff_cash_pins
      WHERE organization_id='${org}' AND auth_user_id='${owner.userId}'`)).toHaveLength(0);
    expect((await post("/payments", sale)).status()).toBe(409);
  } finally {
    harness.adminSql(`DELETE FROM private.staff_cash_pins WHERE organization_id='${org}';
      DELETE FROM app.organization_cash_settings WHERE organization_id='${org}';
      UPDATE app.staff_memberships SET revoked_at=now() WHERE organization_id='${org}'`);
  }
});
