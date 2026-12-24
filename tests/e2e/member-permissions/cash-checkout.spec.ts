import { createHash, randomUUID } from "node:crypto";
import { captureProofScreenshot } from "../proof-screenshot.ts";
import type { Locator, Page } from "@playwright/test";
import { expect, noCustomActionsTest as test, test as defaultActionsTest } from "./journey-fixtures.ts";
import { signIn, signOut } from "./browser-steps.ts";
import { FIXTURE_PASSWORD } from "./local-auth-server.ts";
import { JOURNEY_FIXTURES, JOURNEY_ORGANIZATIONS, JOURNEY_SITES, LOCAL_API_URL } from "./local-harness.ts";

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

async function expectPhoneCard(page: Page, row: Locator, controls: string[]) {
  const original = page.viewportSize();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByRole("columnheader")).toHaveCount(0);
    await expect(row.locator("a, button")).toHaveText(controls);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(1);
    const card = (await row.boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(0);
    expect(card.x + card.width).toBeLessThanOrEqual(width);
    for (const control of await row.locator("a, button").all()) {
      const name = await control.innerText();
      const box = (await control.boundingBox())!;
      expect(box.x, `${name} starts inside the ${width}px card`).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width, `${name} ends inside the ${width}px card`).toBeLessThanOrEqual(card.x + card.width);
      if (!name.includes("Member")) expect(box.height, `${name} is easy to touch`).toBeGreaterThanOrEqual(43.5);
    }
  }
  if (original) await page.setViewportSize(original);
}

const activePlanPath = "/membership-plans?limit=100&offset=0&isActive=true";
type RegistrationTraffic = { planRequests: string[]; registrationPosts: number; failCatalog: boolean; failNextRegistration: boolean };
const registrationTest = test.extend<{}, { traffic: RegistrationTraffic }>({
  traffic: [{ planRequests: [], registrationPosts: 0, failCatalog: false, failNextRegistration: false }, { scope: "worker" }],
  webApiResponseStatus: async ({ traffic }, use) => {
    await use(({ method, path }) => {
      if (method === "POST" && path === "/members/register-and-collect") {
        traffic.registrationPosts += 1;
        if (traffic.failNextRegistration) {
          traffic.failNextRegistration = false;
          return 503;
        }
      }
      if (method === "GET" && (path === "/membership-plans" || path.startsWith("/membership-plans?"))) {
        traffic.planRequests.push(path);
        if (path === activePlanPath && traffic.failCatalog) return 503;
      }
    });
  },
});

const cashCopyTest = test.extend<{}, { cashCopyRequests: string[] }>({
  cashCopyRequests: [[], { scope: "worker" }],
  webApiResponseStatus: async ({ cashCopyRequests }, use) => {
    await use(({ method, path }) => {
      cashCopyRequests.push(`${method} ${path}`);
    });
  },
});

cashCopyTest("Members cash actions use consistent English for Staff and Owner", async ({ page, acceptance, cashCopyRequests }, testInfo) => {
  const { harness } = acceptance;
  const { manager, owner } = JOURNEY_FIXTURES;
  const organization = randomUUID();
  const site = randomUUID();
  const staffMembership = randomUUID();
  const plan = randomUUID();
  const membersPath = `/dashboard/members?organization=${organization}`;
  const registerPath = `/dashboard/members/register?organization=${organization}`;
  const cashCodeName = /^(Set my cash code|Mon code de caisse)$/;
  const labels: Record<string, string | null> = {};
  const traffic: Record<string, string[]> = {};
  harness.adminSql(`
    INSERT INTO app.organizations(id, name, slug, status) VALUES ('${organization}', 'Cash action test', 'cash-action-${organization}', 'active');
    INSERT INTO app.staff_memberships(organization_id, auth_user_id, role) VALUES ('${organization}', '${owner.userId}', 'owner');
    INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role) VALUES ('${staffMembership}', '${organization}', '${manager.userId}', 'manager');
    INSERT INTO app.sites(id, organization_id, name, timezone) VALUES ('${site}', '${organization}', 'Cash action site', 'Africa/Casablanca');
    INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id) VALUES ('${organization}', '${staffMembership}', '${site}');
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price) VALUES ('${plan}', '${organization}', 'Monthly', 1, 300);
  `);

  for (const { actor, role, width } of [{ actor: manager, role: "staff", width: 375 }, { actor: owner, role: "owner", width: 1280 }]) {
    await page.setViewportSize({ width, height: 900 });
    await signIn(page, actor);
    const listStart = cashCopyRequests.length;
    await page.goto(membersPath);
    const header = page.locator("header").filter({ has: page.getByRole("heading", { name: "Members", exact: true }) });
    const codeButton = header.getByRole("button", { name: cashCodeName });
    const registerLink = header.getByRole("link", { name: "Register & collect cash", exact: true });
    const addMember = header.getByRole("button", { name: "Add member" });
    await expect(codeButton).toBeVisible();
    await expect(registerLink).toBeVisible();
    await expect(addMember).toBeVisible();
    for (const action of [codeButton, registerLink, addMember]) {
      const box = await action.boundingBox();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect(box ? box.x + box.width : Infinity).toBeLessThanOrEqual(width);
    }
    labels[`${role} cash-code button`] = await codeButton.textContent();
    await captureProofScreenshot(page, testInfo, `${role}-members-actions`);
    await codeButton.press("Enter");
    const dialog = page.getByRole("dialog", { name: cashCodeName });
    const password = dialog.getByLabel(/^(Gymtrack password|Mot de passe Gymtrack)$/);
    await expect(password).toBeFocused();
    labels[`${role} cash-code dialog`] = await dialog.getByRole("heading").textContent();
    await captureProofScreenshot(page, testInfo, `${role}-cash-code-dialog`, { fullPage: false });
    traffic[`${role} members and code dialog`] = cashCopyRequests.slice(listStart);
    if (actor === owner) {
      const setupStart = cashCopyRequests.length;
      const code = dialog.getByLabel(/^(New 4-digit cash code|Nouveau code à 4 chiffres)$/);
      const confirmation = dialog.getByLabel(/^(Confirm the new code|Confirmer le nouveau code)$/);
      const save = dialog.getByRole("button", { name: /^(Save my cash code|Enregistrer mon code)$/ });
      await password.fill("incorrect-fixture-password");
      await code.fill("5614");
      await confirmation.fill("5614");
      await save.click();
      const status = dialog.getByRole("status");
      await expect(status).toHaveText(/^(Your password couldn’t be verified\.|Votre mot de passe n’a pas été confirmé\.)$/);
      labels["owner cash-code reauthentication error"] = await status.textContent();
      await password.fill(FIXTURE_PASSWORD);
      await code.fill("5614");
      await confirmation.fill("5614");
      await save.click();
      await expect(status).toHaveText(/^(Your cash code was saved\.|Votre code de caisse a été enregistré\.)$/);
      labels["owner cash-code confirmation"] = await status.textContent();
      await dialog.getByRole("button", { name: /^(Close|Fermer)$/ }).click();
      traffic["owner cash-code setup"] = cashCopyRequests.slice(setupStart);
      expect(harness.queryRows(`SELECT 1 FROM private.staff_cash_pin_verifiers
        WHERE organization_id='${organization}' AND auth_user_id='${owner.userId}'`)).toHaveLength(1);
    } else {
      await page.keyboard.press("Escape");
    }
    await expect(dialog).toHaveCount(0);
    await expect(codeButton).toBeFocused();
    await expect(page).toHaveURL(membersPath);

    const registerStart = cashCopyRequests.length;
    await registerLink.press("Enter");
    await expect(page).toHaveURL(registerPath);
    await expect(page.getByRole("heading", { name: "Register a member & collect cash" })).toBeVisible();
    const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText("Register & collect cash");
    await expect(breadcrumb.getByRole("link", { name: "Members" })).toHaveAttribute("href", membersPath);
    await page.getByLabel("Plan", { exact: true }).selectOption(plan);
    traffic[`${role} registration navigation`] = cashCopyRequests.slice(registerStart);
    if (actor === manager) {
      await captureProofScreenshot(page, testInfo, "staff-registration");
      harness.adminSql(`INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required, updated_by_auth_user_id)
        VALUES ('${organization}', true, '${owner.userId}');`);
      await page.getByLabel("First name", { exact: true }).fill("Test");
      await page.getByLabel("Last name", { exact: true }).fill("Member");
      const recoveryStart = cashCopyRequests.length;
      await page.getByRole("button", { name: "Confirm Cash Received" }).click();
      const recovery = page.getByRole("alert").filter({ hasText: "Your cash code isn’t set up." });
      await expect(recovery).toBeVisible();
      const setup = page.getByRole("button", { name: cashCodeName });
      await expect(setup).toBeVisible();
      labels["staff recovery button"] = await setup.textContent();
      labels["staff recovery hint"] = await page.locator("#register-pin-hint").textContent();
      labels["staff recovery alert"] = await recovery.textContent();
      await setup.scrollIntoViewIfNeeded();
      await captureProofScreenshot(page, testInfo, "staff-cash-code-recovery", { fullPage: false });
      await setup.press("Enter");
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(setup).toBeFocused();
      await expect(page).toHaveURL(registerPath);
      await expect(page.getByLabel("First name", { exact: true })).toHaveValue("Test");
      traffic["staff registration recovery"] = cashCopyRequests.slice(recoveryStart);
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);

      await setup.press("Enter");
      await expect(dialog).toBeVisible();
      await dialog.getByLabel("Gymtrack password").fill(FIXTURE_PASSWORD);
      await dialog.getByLabel("New 4-digit cash code").fill("5614");
      await dialog.getByLabel("Confirm the new code").fill("5614");
      await dialog.getByRole("button", { name: "Save my cash code" }).click();
      await expect(dialog.getByRole("status")).toHaveText("Your cash code was saved.");
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("alert").filter({ hasText: "Your cash code isn’t set up." })).toHaveCount(0);
      await expect(page.getByRole("button", { name: cashCodeName })).toHaveCount(0);
      await expect(page.locator("#register-pin-hint")).toHaveText("Your personal cash code confirms this collection.");
      await expect(page.getByLabel("Cash code (4 digits)")).toBeFocused();
      await expect(page.getByLabel("First name", { exact: true })).toHaveValue("Test");
      await expect(page.getByLabel("Last name", { exact: true })).toHaveValue("Member");
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);
      expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(0);

      await page.locator("#register-email").fill("cash-checkout@example.test");
      const tomorrow = new Date(`${siteToday()}T00:00:00Z`);
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      await page.locator("#register-startDate").fill(tomorrow.toISOString().slice(0, 10));
      const draft = await Promise.all(["site", "plan", "firstName", "lastName", "phone", "email", "startDate"].map(async field => {
        const input = page.locator(`#register-${field}`);
        return { input, value: await input.inputValue() };
      }));
      const registrationKey = page.locator('input[name="idempotencyKey"]');
      await expect(registrationKey).toHaveValue(/^[0-9a-f-]{36}$/i);
      const keyBeforeRetry = await registrationKey.inputValue();
      const pinInput = page.getByLabel("Cash code (4 digits)");
      await pinInput.fill("0000");
      await page.getByRole("button", { name: "Confirm Cash Received" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Incorrect cash code. Try again." })).toBeVisible();
      await expect(pinInput).toBeFocused();
      await expect(pinInput).toHaveValue("");
      for (const { input, value } of draft) await expect(input).toHaveValue(value);
      await expect(registrationKey).toHaveValue(keyBeforeRetry);
      await expect(page).toHaveURL(registerPath);
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);
      expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(0);

      await pinInput.fill("5614");
      await page.getByRole("button", { name: "Confirm Cash Received" }).click();
      const originalReceipt = page.getByRole("link", { name: "Open the member record" });
      await expect(originalReceipt).toBeVisible();
      await expect(page.getByText(/A previous registration still needs confirmation/)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Check previous registration" })).toHaveCount(0);
      const receiptHref = await originalReceipt.getAttribute("href");
      expect(receiptHref).toBeTruthy();
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
      expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(1);

      const storageKey = "gymtrack-register-attempt:" + createHash("sha256")
        .update(JSON.stringify([manager.userId, organization])).digest("hex");
      await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
      await page.goto("/dashboard/members?organization=" + organization);
      await page.goto(registerPath);
      await expect(registrationKey).toHaveValue(/^[0-9a-f-]{36}$/i);
      await expect(registrationKey).not.toHaveValue(keyBeforeRetry);
      await expect(page.getByText(/A previous registration still needs confirmation/)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Confirm Cash Received" })).toBeVisible();

      await page.evaluate(({ key, attempt }) => sessionStorage.setItem(key, attempt), { key: storageKey, attempt: keyBeforeRetry });
      await page.reload();
      await expect(registrationKey).toHaveValue(keyBeforeRetry);
      await expect(page.getByText(/A previous registration still needs confirmation/)).toBeVisible();
      async function restoreDraft() {
        for (const { input, value } of draft) {
          if (await input.evaluate(element => element.tagName === "SELECT")) await input.selectOption(value);
          else await input.fill(value);
        }
      }
      await restoreDraft();
      await pinInput.fill("0000");
      await page.getByRole("button", { name: "Recover previous registration" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Incorrect cash code. Try again." })).toBeVisible();
      await page.reload();
      await expect(registrationKey).toHaveValue(keyBeforeRetry);
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
      expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(1);
      await page.getByRole("button", { name: "Check previous registration" }).click();
      await expect(originalReceipt).toHaveAttribute("href", receiptHref ?? "");
      await expect(page.getByText(/A previous registration still needs confirmation/)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Recover previous registration" })).toHaveCount(0);
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
      expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(1);

      const receiptLookup = (authActor: Parameters<typeof acceptance.auth.tokenFor>[0], scope: string, attemptKey: string) => page.request.get(
        `${LOCAL_API_URL}/members/register-and-collect/receipt`,
        { headers: { authorization: `Bearer ${acceptance.auth.tokenFor(authActor)}`, "x-organization-id": scope, "idempotency-key": attemptKey } },
      );
      const unknownReceipt = await receiptLookup(manager, organization, randomUUID());
      expect(unknownReceipt.status()).toBe(200);
      expect(await unknownReceipt.json()).toEqual({ status: "unconfirmed" });
      const otherActorReceipt = await receiptLookup(owner, organization, keyBeforeRetry);
      expect(otherActorReceipt.status()).toBe(200);
      expect(await otherActorReceipt.json()).toEqual({ status: "unconfirmed" });

      await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
      await page.evaluate(({ key, attempt }) => sessionStorage.setItem(key, attempt), { key: storageKey, attempt: keyBeforeRetry });
      harness.adminSql(`UPDATE app.membership_plans SET is_active=false WHERE id='${plan}';`);
      try {
        await page.reload();
        await expect(page.getByText("No active membership plans", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Check previous registration" }).click();
        const acknowledge = page.getByRole("button", { name: "Acknowledge receipt and open member record" });
        await expect(acknowledge).toBeVisible();
        expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
        expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(1);
        await acknowledge.click();
        await expect(page).toHaveURL(receiptHref ?? "");
        await page.goto(registerPath);
        await expect(page.getByRole("button", { name: "Check previous registration" })).toHaveCount(0);
      } finally {
        harness.adminSql(`UPDATE app.membership_plans SET is_active=true WHERE id='${plan}';`);
      }
    }
    await signOut(page);
    await expect(page).toHaveURL(/\/$/);
  }

  await testInfo.attach("cash-action-api-requests", { body: JSON.stringify(traffic), contentType: "application/json" });
  await test.step("use the same English label on both cash-code entry points", () => {
    expect(labels, "Members and recovery use the same English cash-code action").toEqual({
      "staff cash-code button": "Set my cash code",
      "staff cash-code dialog": "Set my cash code",
      "staff recovery button": "Set my cash code",
      "staff recovery hint": expect.stringContaining("Set my cash code"),
      "staff recovery alert": expect.stringContaining("Set my cash code"),
      "owner cash-code button": "Set my cash code",
      "owner cash-code dialog": "Set my cash code",
      "owner cash-code reauthentication error": "Your password couldn’t be verified.",
      "owner cash-code confirmation": "Your cash code was saved.",
    });
  });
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
  await page.goto(registerPath);
  const registrationKey = page.locator('input[name="idempotencyKey"]');
  await expect(registrationKey).toHaveValue(/^[0-9a-f-]{36}$/i);
  const keyBeforeUnknown = await registrationKey.inputValue();
  const storageKey = "gymtrack-register-attempt:" + createHash("sha256")
    .update(JSON.stringify([owner.userId, organization])).digest("hex");
  await page.getByLabel("Site", { exact: true }).selectOption(site);
  await page.getByLabel("Plan", { exact: true }).selectOption(plan);
  await page.getByLabel("First name", { exact: true }).fill("Test");
  await page.getByLabel("Last name", { exact: true }).fill("Registration");
  traffic.failNextRegistration = true;
  await page.getByRole("button", { name: "Confirm Cash Received" }).click();
  const retryButton = page.getByRole("button", { name: "Retry the same collection" });
  await expect(retryButton).toBeVisible();
  expect(await page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBe(keyBeforeUnknown);
  await retryButton.click();
  await expect(page.getByRole("link", { name: "Open the member record" })).toBeVisible();
  await expect(page.getByText(/A previous registration still needs confirmation/)).toHaveCount(0);
  await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
  expect(traffic.registrationPosts).toBe(3);
  expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
  await page.goto(registerPath);
  await expect(registrationKey).toHaveValue(/^[0-9a-f-]{36}$/i);
  await expect(registrationKey).not.toHaveValue(keyBeforeUnknown);
  await expect(page.getByText(/A previous registration still needs confirmation/)).toHaveCount(0);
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
    const checkoutRead = "**/dashboard/deadlines/checkout-read";
    let releaseRead!: () => void;
    const delayedRead = new Promise<void>(resolve => { releaseRead = resolve; });
    const renewal = row.getByRole("button", { name: "Renouveler" });
    await page.route(checkoutRead, async (route) => {
      await delayedRead;
      await route.fulfill({ status: 503 }).catch(() => {});
    });
    try {
      const requested = page.waitForRequest((candidate) => candidate.url().endsWith("/checkout-read"));
      await renewal.click();
      const read = await requested;
      const cancelled = page.waitForEvent("requestfailed", { predicate: (candidate) => candidate === read });
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(renewal).toBeFocused();
      expect((await cancelled).failure()?.errorText).toBe("net::ERR_ABORTED");
    } finally {
      releaseRead();
      await page.unroute(checkoutRead);
    }
    await row.getByRole("button", { name: "Renouveler" }).click();
    const startInput = dialog.getByLabel("Date de début");
    const start = await startInput.inputValue();
    expect(start).toBe(siteToday());
    await expect(dialog.getByLabel("Formule").locator("option:checked")).toHaveText("Mensuel · 300,00 MAD");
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
    await row.getByRole("button", { name: "Encaisser", exact: true }).click();
    await dialog.getByLabel("Code de caisse", { exact: true }).fill(pin);
    await dialog.getByRole("button", { name: "Confirmer les 300,00 MAD" }).click();
    await expect(dialog.getByText("Paiement enregistré.")).toBeVisible();
    const receipts = harness.queryRows(`SELECT id FROM app.payments WHERE membership_period_id='${period}'`);
    expect(receipts).toHaveLength(1);
    await dialog.getByRole("button", { name: "Fermer" }).click();
    await expect(row).toHaveCount(0);
    expect((await post("/payments", sale)).status()).toBe(409);
    await page.goto("/dashboard/payments?organization=" + org);
    const correct = page.getByRole("button", { name: "Corriger", exact: true }).first();
    await correct.click();
    await expect(dialog.getByRole("heading", { name: "Corriger ce règlement" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(correct).toBeFocused();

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

test("ledger credits the original collector after the owner corrects the assistant's collection", async ({ page, acceptance }) => {
  const { owner, manager } = JOURNEY_FIXTURES;
  const { harness } = acceptance;
  const org = randomUUID(), site = randomUUID(), member = randomUUID(), plan = randomUUID(), ownerPlan = randomUUID();
  const membership = randomUUID(), period = randomUUID(), managerMembership = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Collector credit test','collector-credit-${org}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES ('${org}','${owner.userId}','owner');
    INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role) VALUES ('${managerMembership}','${org}','${manager.userId}','manager');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Collector site','Africa/Casablanca');
    INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES ('${org}','${managerMembership}','${site}');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone) VALUES ('${member}','${org}','${site}','Assistantpay','Member','+212600000644');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,100);
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${ownerPlan}','${org}','Annuel',12,300);
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${org}','${site}','${member}','${plan}','2020-01-01','2020-01-31');
    INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES ('${period}','${org}','${site}','${member}','${membership}','2020-01-01','2020-02-01','2020-01-01',10000);`);

  await signIn(page, manager);
  await page.goto("/dashboard/deadlines?organization=" + org + "&view=overdue");
  const dueRow = page.getByRole("row").filter({ hasText: "Assistantpay" });
  await expect(dueRow).toBeVisible();
  await expectPhoneCard(page, dueRow, ["Assistantpay Member", "Encaisser", "Renouveler", "Rappel WhatsApp", "Copier le message"]);
  const collect = dueRow.getByRole("button", { name: "Encaisser", exact: true });
  const collectDialog = page.getByRole("dialog");
  await collect.click();
  await expect(collectDialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(collectDialog).toHaveCount(0);
  await expect(collect, "closing returns to the same member").toBeFocused();
  await collect.click();
  await collectDialog.getByRole("button", { name: "Confirmer les 100,00 MAD" }).click();
  await expect(collectDialog.getByText("Paiement enregistré.")).toBeVisible();
  await collectDialog.getByRole("button", { name: "Fermer" }).click();
  await expect(collectDialog).toHaveCount(0);
  await signOut(page);
  await expect(page).toHaveURL(/\/$/);

  await signIn(page, owner);
  await page.goto(`/dashboard/members/register?organization=${org}`);
  await page.getByLabel("Site", { exact: true }).selectOption(site);
  await page.getByLabel("Plan", { exact: true }).selectOption(ownerPlan);
  await page.getByLabel("First name", { exact: true }).fill("Ownerpay");
  await page.getByLabel("Last name", { exact: true }).fill("Member");
  await page.getByRole("button", { name: "Confirm Cash Received" }).click();
  await expect(page.getByRole("link", { name: "Open the member record" })).toBeVisible();

  await page.goto("/dashboard/payments?organization=" + org);
  const assistantRow = page.getByRole("row").filter({ hasText: "100,00 MAD" });
  const ownerRow = page.getByRole("row").filter({ hasText: "300,00 MAD" });
  await expect(assistantRow).toContainText("Assistant");
  await expect(assistantRow).not.toContainText("Auteur inconnu");
  await expect(ownerRow).toContainText("Owner");
  await expect(ownerRow).not.toContainText("Auteur inconnu");
  await expectPhoneCard(page, ownerRow, ["Corriger", "Voir l’abonnement"]);

  await assistantRow.getByRole("button", { name: "Corriger", exact: true }).click();
  const correctionDialog = page.getByRole("dialog");
  await expect(correctionDialog.getByRole("heading", { name: "Corriger ce règlement" })).toBeVisible();
  await correctionDialog.getByLabel("Motif de correction").fill("Erreur signalée en test");
  await correctionDialog.getByRole("button", { name: "Confirmer la correction" }).click();
  await expect(correctionDialog.getByText("Correction enregistrée. Le reçu d’origine est conservé et marqué comme inversé.")).toBeVisible();
  await correctionDialog.getByRole("button", { name: "Fermer" }).click();
  await expect(correctionDialog).toHaveCount(0);

  await expect(page.getByRole("row").filter({ hasText: "100,00 MAD" })).toContainText("Assistant");
  await expect(page.getByRole("row").filter({ hasText: "100,00 MAD" })).toContainText("Inversé");
  await expect(page.getByRole("row").filter({ hasText: "100,00 MAD" })).toContainText("Erreur signalée en test");
  await expectPhoneCard(page, assistantRow, []);
  await expect(page.getByRole("row").filter({ hasText: "300,00 MAD" })).toContainText("Owner");

  expect(harness.queryRows(`SELECT p.recorded_by_auth_user_id AS recorder, r.reversed_by_auth_user_id AS corrector, p.amount_minor::text AS amount
    FROM app.payments p JOIN app.payment_reversals r ON r.payment_id = p.id
    WHERE p.organization_id = '${org}'`)).toEqual([
    { recorder: manager.userId, corrector: owner.userId, amount: "10000" },
  ]);
  expect(harness.queryRows(`SELECT recorded_by_auth_user_id AS recorder, amount_minor::text AS amount
    FROM app.payments WHERE organization_id = '${org}' AND amount_minor = 30000`)).toEqual([
    { recorder: owner.userId, amount: "30000" },
  ]);

  await page.getByRole("button", { name: "Afficher les encaisseurs", exact: true }).click();
  await page.getByRole("combobox", { name: "Encaissé par" }).fill("Owner");
  const ownerOption = page.getByRole("option", { name: /Owner/ });
  await expect(ownerOption).toBeVisible();
  await ownerOption.click();
  await expect(page).not.toHaveURL(/recordedByAuthUserId=/);
  await page.getByRole("button", { name: "Appliquer les filtres" }).click();
  await expect(page).toHaveURL(new RegExp(`recordedByAuthUserId=${owner.userId}`));
  await expect(page.getByRole("row").filter({ hasText: "300,00 MAD" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "100,00 MAD" })).toHaveCount(0);
});

test("Staff sets up a required cash code and recovers the same checkout after each refusal", async ({ page, acceptance }, testInfo) => {
  const { harness } = acceptance;
  const { manager, owner } = JOURNEY_FIXTURES;
  const organization = randomUUID();
  const site = randomUUID();
  const managerMembership = randomUUID();
  const member = randomUUID();
  const plan = randomUUID();
  const membership = randomUUID();
  const period = randomUUID();
  const pin = "5614";
  const dashboardPath = `/dashboard?organization=${organization}`;
  const prompt = page.getByRole("heading", { name: "Configurer mon code de caisse" });
  harness.adminSql(`
    INSERT INTO app.organizations(id, name, slug, status) VALUES ('${organization}', 'Cash setup test', 'cash-setup-${organization}', 'active');
    INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role) VALUES ('${managerMembership}', '${organization}', '${manager.userId}', 'manager');
    INSERT INTO app.sites(id, organization_id, name, timezone) VALUES ('${site}', '${organization}', 'Cash setup site', 'Africa/Casablanca');
    INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id) VALUES ('${organization}', '${managerMembership}', '${site}');
    INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required, updated_by_auth_user_id) VALUES ('${organization}', true, '${owner.userId}');
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price) VALUES ('${plan}', '${organization}', 'Mensuel', 1, 300);
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name) VALUES ('${member}', '${organization}', '${site}', 'Setup', 'Member');
    INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date)
      VALUES ('${membership}', '${organization}', '${site}', '${member}', '${plan}', '2020-01-01', '2020-01-31');
    INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id, starts_on, ends_on_exclusive, due_date, price_minor)
      VALUES ('${period}', '${organization}', '${site}', '${member}', '${membership}', '2020-01-01', '2020-02-01', '2020-01-01', 30000);
  `);
  const payments = (): number => harness.queryRows(`SELECT id FROM app.payments WHERE membership_period_id='${period}'`).length;
  try {
    await signIn(page, manager);
    await test.step("invite an eligible collector who has no code for this gym", async () => {
      await page.goto(dashboardPath);
      await expect(prompt).toBeVisible();
      await captureProofScreenshot(page, testInfo, "staff-cash-setup-prompt");
    });

    await page.goto(`/dashboard/deadlines?organization=${organization}&view=overdue`);
    const row = page.getByRole("row").filter({ hasText: "01/01/2020" });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Encaisser", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const status = dialog.getByRole("status");

    await test.step("name the missing code and keep the checkout draft", async () => {
      await dialog.getByLabel("Code de caisse", { exact: true }).fill("1234");
      await dialog.getByRole("button", { name: "Confirmer les 300,00 MAD" }).click();
      await expect(status).toHaveText("Votre code de caisse n’est pas configuré.");
      await expect(dialog.getByRole("button", { name: "Configurer mon code de caisse" })).toBeVisible();
      await expect(dialog.getByText(/Espèces ·/)).toBeVisible();
      expect(payments(), "the refused code writes no payment").toBe(0);
    });

    await test.step("configure the code in place and return to the same operation", async () => {
      await dialog.getByRole("button", { name: "Configurer mon code de caisse" }).click();
      await dialog.getByLabel("Mot de passe Gymtrack").fill(FIXTURE_PASSWORD);
      await dialog.getByLabel("Nouveau code à 4 chiffres").fill(pin);
      await dialog.getByLabel("Confirmer le nouveau code").fill(pin);
      await dialog.getByRole("button", { name: "Enregistrer mon code" }).click();
      await expect(status).toHaveText("Votre code de caisse a été enregistré. Reprenez votre opération.");
      await expect(dialog.getByText(/Espèces ·/)).toBeVisible();
    });

    await test.step("refuse a wrong renewal code, keep the draft, then renew once", async () => {
      await dialog.getByRole("button", { name: "Annuler" }).click();
      await expect(dialog).toHaveCount(0);
      await row.getByRole("button", { name: "Renouveler" }).click();
      const renewalDialog = page.getByRole("dialog");
      const renewalStatus = renewalDialog.getByRole("status");
      const planSelect = renewalDialog.getByRole("combobox", { name: "Formule", exact: true });
      const startInput = renewalDialog.getByLabel("Date de début");
      await expect(planSelect).toHaveValue(plan);
      const start = await startInput.inputValue();
      const renewalPin = renewalDialog.getByLabel("Code de caisse", { exact: true });
      await renewalPin.fill("0000");
      await renewalDialog.getByRole("button", { name: "Confirmer le renouvellement" }).click();
      await expect(renewalStatus).toHaveText("Code de caisse incorrect. Réessayez.");
      await expect(renewalPin).toBeFocused();
      await expect(planSelect).toHaveValue(plan);
      await expect(startInput).toHaveValue(start);
      expect(harness.queryRows(`SELECT id FROM app.memberships WHERE customer_id='${member}'`)).toHaveLength(1);
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);
      await renewalPin.fill(pin);
      await renewalDialog.getByRole("button", { name: "Confirmer le renouvellement" }).click();
      await expect(renewalDialog.getByText(/Abonnement renouvelé du/)).toBeVisible();
      await expect(renewalDialog.getByText("Reçu d’encaissement")).toBeVisible();
      expect(harness.queryRows(`SELECT id FROM app.memberships WHERE customer_id='${member}'`)).toHaveLength(2);
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
      await renewalDialog.getByRole("button", { name: "Fermer" }).click();
      await expect(renewalDialog).toHaveCount(0);
      await row.getByRole("button", { name: "Encaisser", exact: true }).click();
    });

    await test.step("refuse a wrong code without losing the draft or creating a payment", async () => {
      const pinInput = dialog.getByLabel("Code de caisse", { exact: true });
      await pinInput.fill("0000");
      await dialog.getByRole("button", { name: "Confirmer les 300,00 MAD" }).click();
      await expect(status).toHaveText("Code de caisse incorrect. Réessayez.");
      await expect(pinInput).toBeFocused();
      await expect(dialog.getByText(/Espèces ·/)).toBeVisible();
      expect(payments()).toBe(0);
    });

    await test.step("confirm once with the new code and produce one receipt", async () => {
      await dialog.getByLabel("Code de caisse", { exact: true }).fill(pin);
      await dialog.getByRole("button", { name: "Confirmer les 300,00 MAD" }).click();
      await expect(dialog.getByText("Paiement enregistré.")).toBeVisible();
      expect(payments()).toBe(1);
      await dialog.getByRole("button", { name: "Fermer" }).click();
    });

    await test.step("drop the invitation once configured and restore it on reset or policy change", async () => {
      await page.goto(dashboardPath);
      await expect(prompt).toHaveCount(0);
      harness.adminSql(`DELETE FROM private.staff_cash_pin_verifiers WHERE organization_id='${organization}';
        DELETE FROM private.staff_cash_pins WHERE organization_id='${organization}';`);
      await page.goto(dashboardPath);
      await expect(prompt).toBeVisible();
      harness.adminSql(`UPDATE app.organization_cash_settings SET cash_pin_required=false WHERE organization_id='${organization}';`);
      await page.goto(dashboardPath);
      await expect(prompt).toHaveCount(0);
      harness.adminSql(`UPDATE app.organization_cash_settings SET cash_pin_required=true WHERE organization_id='${organization}';`);
      await page.goto(dashboardPath);
      await expect(prompt).toBeVisible();
    });
  } finally {
    harness.adminSql(`DELETE FROM private.staff_cash_pins WHERE organization_id='${organization}';
      DELETE FROM app.organization_cash_settings WHERE organization_id='${organization}';
      UPDATE app.staff_memberships SET revoked_at=now() WHERE organization_id='${organization}';`);
  }
});

test("reversal offers code setup after a reset leaves the loaded page with a stale configured code", async ({ page, request, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const { harness, auth } = acceptance;
  const org = randomUUID(), site = randomUUID(), member = randomUUID(), plan = randomUUID(), membership = randomUUID(), period = randomUUID();
  const pin = "5614";
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Reversal reset test','reversal-reset-${org}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES ('${org}','${owner.userId}','owner');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Reversal site','Africa/Casablanca');
    INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required, updated_by_auth_user_id) VALUES ('${org}', true, '${owner.userId}');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES ('${member}','${org}','${site}','Reversal','Member');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,300);
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${org}','${site}','${member}','${plan}','2020-01-01','2020-01-31');
    INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES ('${period}','${org}','${site}','${member}','${membership}','2020-01-01','2020-02-01','2020-01-01',30000);`);
  const headers = { authorization: "Bearer " + auth.tokenFor(owner), "x-organization-id": org, "idempotency-key": randomUUID() };
  try {
    expect((await request.post(LOCAL_API_URL + "/payments/cash-code", { headers, data: { pin, password: FIXTURE_PASSWORD } })).status()).toBe(201);
    const sale = await request.post(LOCAL_API_URL + "/payments", { headers, data: { periodId: period, amountMinor: "30000", pin } });
    expect(sale.status()).toBe(201);
    const paymentId = (await sale.json()).id as string;

    await signIn(page, owner);
    await page.goto("/dashboard/payments?organization=" + org);
    harness.adminSql(`DELETE FROM private.staff_cash_pin_verifiers WHERE organization_id='${org}' AND auth_user_id='${owner.userId}';
      DELETE FROM private.staff_cash_pins WHERE organization_id='${org}' AND auth_user_id='${owner.userId}';`);
    await page.getByRole("button", { name: "Corriger", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "Corriger ce règlement" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Motif de correction").fill("Erreur signalée en test");
    await dialog.getByLabel("Code de caisse", { exact: true }).fill(pin);
    await dialog.getByRole("button", { name: "Confirmer la correction" }).click();
    await expect(dialog.getByRole("status")).toHaveText("Votre code de caisse n’est pas configuré.");
    await expect(dialog.getByText("Aucun code de caisse n’est encore enregistré pour votre compte.")).toBeVisible();
    const setup = dialog.getByRole("button", { name: "Mon code de caisse" });
    await expect(setup).toBeVisible();
    expect(harness.queryRows(`SELECT id FROM app.payment_reversals WHERE payment_id='${paymentId}'`)).toHaveLength(0);

    await setup.click();
    const codeDialog = page.getByRole("dialog", { name: "Mon code de caisse" });
    await expect(codeDialog).toBeVisible();
    await codeDialog.getByLabel("Mot de passe Gymtrack").fill(FIXTURE_PASSWORD);
    await codeDialog.getByLabel("Nouveau code à 4 chiffres").fill(pin);
    await codeDialog.getByLabel("Confirmer le nouveau code").fill(pin);
    await codeDialog.getByRole("button", { name: "Enregistrer mon code" }).click();
    await expect(codeDialog.getByText("Votre code de caisse a été enregistré.")).toBeVisible();
    await codeDialog.getByRole("button", { name: "Fermer" }).click();
    await expect(codeDialog).toHaveCount(0);
    await expect(dialog.getByRole("status")).toHaveText("Votre code de caisse a été enregistré. Reprenez votre opération.");
    await expect(dialog.getByRole("button", { name: "Mon code de caisse" })).toHaveCount(0);
    await expect(dialog.getByText("Aucun code de caisse n’est encore enregistré pour votre compte.")).toHaveCount(0);
    await expect(dialog.getByLabel("Code de caisse", { exact: true })).toBeFocused();
    await expect(dialog.getByLabel("Motif de correction")).toHaveValue("Erreur signalée en test");

    await dialog.getByLabel("Code de caisse", { exact: true }).fill(pin);
    await dialog.getByRole("button", { name: "Confirmer la correction" }).click();
    await expect(dialog.getByText("Correction enregistrée. Le reçu d’origine est conservé et marqué comme inversé.")).toBeVisible();
    expect(harness.queryRows(`SELECT id FROM app.payment_reversals WHERE payment_id='${paymentId}'`)).toHaveLength(1);
  } finally {
    harness.adminSql(`DELETE FROM private.staff_cash_pins WHERE organization_id='${org}';
      DELETE FROM app.organization_cash_settings WHERE organization_id='${org}';
      UPDATE app.staff_memberships SET revoked_at=now() WHERE organization_id='${org}';`);
  }
});

defaultActionsTest("a role without cash permission is sent to the Owner instead of a code prompt", async ({ page }) => {
  const organization = JOURNEY_ORGANIZATIONS.primary.id;
  await signIn(page, JOURNEY_FIXTURES.scopedStaff);
  await page.goto(`/dashboard/members/register?organization=${organization}`);
  await expect(page.getByRole("heading", { name: "Registration is unavailable" })).toBeVisible();
  await expect(page.getByText("Your role does not include cash collection. Ask the gym owner to check your role permissions.")).toBeVisible();
  await expect(page.getByLabel(/cash code/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /set my cash code/i })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Back to dashboard" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Members" })).toBeVisible();
});

defaultActionsTest("cashier preset provisions two staff with one restricted role", async ({ page, request, acceptance }) => {
  const organization = randomUUID();
  const siteA = randomUUID();
  const siteB = randomUUID();
  const planId = randomUUID();
  const { owner } = JOURNEY_FIXTURES;
  const { harness, auth, mail } = acceptance;
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${organization}','Cashier gym','cashier-${organization}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES ('${organization}','${owner.userId}','owner');
    INSERT INTO app.sites(id,organization_id,name) VALUES ('${siteA}','${organization}','Site A'), ('${siteB}','${organization}','Site B');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${planId}','${organization}','Monthly',1,300);
  `);
  const roles = () => harness.queryRows(`SELECT id FROM app.staff_roles WHERE organization_id='${organization}'`);
  await signIn(page, owner);
  await page.goto(`/dashboard/staff?organization=${organization}`);
  await expect(page.getByText("No staff yet", { exact: true })).toBeVisible();
  const addStaff = page.getByRole("button", { name: "Add staff", exact: true });
  await expect(addStaff, "the header and the empty team both offer Add staff").toHaveCount(2);
  await addStaff.last().click();
  await page.getByLabel("Custom role").selectOption("cashier");
  await expect(page.getByText(/Permet de créer la période/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Create staff account" })).toBeDisabled();
  await page.getByLabel("Site A", {exact:true}).check();
  await page.getByRole("button", {name:"Cancel",exact:true}).click();
  await page.getByRole("alertdialog", {name:"Discard your changes?",exact:true}).getByRole("button", {name:"Discard changes",exact:true}).click();
  expect(roles()).toEqual([]);
  const own = { authorization: `Bearer ${auth.tokenFor(owner)}`, "x-organization-id": organization };
  const create = (email: string, siteIds = [siteA]) => request.post(`${LOCAL_API_URL}/staff`, {
    headers: {...own, "idempotency-key": randomUUID()},
    data: {email, displayName:"Cashier", rolePreset:"cashier", siteIds},
  });
  const email = `cashier-${randomUUID()}@example.test`;
  const foreignSite = JOURNEY_SITES.primary.id;
  expect((await create(email, [foreignSite])).status()).toBe(400);
  expect(roles()).toEqual([]);
  const results = await Promise.all([create(email), create(`second-${randomUUID()}@example.test`)]);
  for (const response of results) expect(await response.json()).toMatchObject({status:"provisioned"});
  expect(roles()).toHaveLength(1);
  await addStaff.last().click();
  await page.getByLabel("Name", {exact:true}).fill("Third cashier");
  await page.getByLabel("Email", {exact:true}).fill(`third-${randomUUID()}@example.test`);
  await page.getByLabel("Custom role").selectOption("cashier");
  await page.getByLabel("Site A", {exact:true}).check();
  await page.getByRole("button", {name:"Create staff account"}).click();
  const cashierDialog = page.getByRole("dialog", { name: "Staff account created" });
  await expect(cashierDialog).toBeVisible();
  await expect(cashierDialog).toContainText("Third cashier");
  await cashierDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(cashierDialog).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Staff members" }).getByRole("link", { name: /Third cashier/ })).toBeVisible();
  await expect(addStaff, "focus returns to the remaining button").toBeFocused();
  expect(roles()).toHaveLength(1);
  const [row] = harness.queryRows(`SELECT auth_user_id FROM private.staff_provisioning_operations WHERE organization_id='${organization}' AND contact_email='${email}'`);
  const identity = {email, userId:String(row?.auth_user_id)};
  await page.goto("/logout");
  const temporary = mail.credentialFor(email);
  await signIn(page, identity, temporary);
  await page.getByLabel("Current temporary password").fill(temporary);
  const replacement = `Changed-${randomUUID()}!`;
  await page.getByLabel("New password",{exact:true}).fill(replacement);
  await page.getByLabel("Confirm new password").fill(replacement);
  await page.getByRole("button",{name:"Change password"}).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 30_000 });
  const headers = {authorization:`Bearer ${auth.tokenFor(identity)}`, "x-organization-id": organization};
  const post = (path:string, data:Record<string,unknown>) => request.post(LOCAL_API_URL+path,{headers:{...headers,"idempotency-key":randomUUID()},data});
  expect((await post("/staff",{email,displayName:"Denied",rolePreset:"cashier",siteIds:[siteB]})).status()).toBe(403);
  const sale = {siteId:siteA,firstName:"Test",lastName:"Cashier",planId};
  const registered = await post("/members/register-and-collect",sale);
  expect(registered.ok()).toBe(true);
  const registration = await registered.json();
  expect(registration.receipt.paymentId).toBeTruthy();
  const renewal = `/membership-deadlines/${registration.membership.id}/renewal`;
  const options = await request.get(LOCAL_API_URL+renewal,{headers});
  const {defaultStart} = await options.json();
  const renewed = await post(renewal,{planId,startDate:defaultStart,endDate:renewalEnd(defaultStart),price:"300.00",collectCash:true});
  expect((await renewed.json()).receipt.paymentId).toBeTruthy();
  expect((await post("/members/register-and-collect",{...sale,siteId:siteB})).status()).toBe(403);
  expect(harness.queryRows(`SELECT id FROM app.customers WHERE site_id='${siteB}'`)).toEqual([]);
  for (const path of ["/payments","/payments/summary","/staff","/staff-roles"]) {
    expect((await request.get(LOCAL_API_URL+path,{headers})).status()).toBe(403);
  }
  expect((await post(`/payments/${registration.receipt.paymentId}/reversals`,{reason:"Fixture"})).status()).toBe(403);
  const role = roles()[0];
  harness.adminSql(`DELETE FROM app.staff_role_permissions WHERE staff_role_id='${role.id}' AND permission_key='payments.collect'`);
  expect((await create(`conflict-${randomUUID()}@example.test`)).status()).toBe(409);
  expect(roles()).toEqual([role]);
  expect(harness.queryRows(`SELECT 1 FROM app.staff_role_permissions WHERE staff_role_id='${role.id}' AND permission_key='payments.collect'`)).toEqual([]);
});

test("cashier preset explains unavailable permissions and missing sites before confirmation", async ({ page, acceptance }) => {
  const organization = randomUUID();
  const owner = JOURNEY_FIXTURES.owner;
  acceptance.harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${organization}','Empty gym','empty-${organization}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES ('${organization}','${owner.userId}','owner');
  `);
  await signIn(page, owner);
  await page.goto(`/dashboard/staff?organization=${organization}`);
  await page.getByRole("button", { name: "Add staff", exact: true }).first().click();
  await page.getByLabel("Custom role").selectOption("cashier");
  await expect(page.getByText("There are no active sites.")).toBeVisible();
  await expect(page.getByRole("listitem").filter({hasText:"Generate billing periods"})).toContainText("(unavailable)");
  await expect(page.getByRole("button",{name:"Create staff account"})).toBeDisabled();
});

test("Register & collect cash asks before leaving unsaved entries, handles refresh, receipt popup and full-page dialog forms", async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const orgId = JOURNEY_ORGANIZATIONS.primary.id;
  const registerPath = `/dashboard/members/register?organization=${encodeURIComponent(orgId)}`;
  const membersPath = `/dashboard/members?organization=${encodeURIComponent(orgId)}`;
  const plansNewPath = `/dashboard/plans/new?organization=${encodeURIComponent(orgId)}`;
  const stamp = randomUUID().slice(0, 8);
  const planId = randomUUID();
  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
    VALUES ('${planId}', '${orgId}', 'Unsaved 628 Plan ${stamp}', 1, 1250)
  `);
  const clickMenuLink = async (name: string) => {
    const toggle = page.getByRole("button", { name: "Open navigation" });
    if (await toggle.isVisible()) {
      await toggle.click();
      await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
    }
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    const nav = (await drawer.isVisible()) ? drawer : page.getByRole("complementary", { name: "Workspace sidebar" });
    await nav.getByRole("link", { name, exact: true }).click();
  };

  await signIn(page, owner);
  await page.goto(registerPath);
  await expect(page.getByLabel("First name")).toBeVisible();

  await page.getByRole("link", { name: "Cancel", exact: true }).click();
  await expect(page).toHaveURL(membersPath);

  await page.goto(registerPath);
  await page.getByLabel("First name").fill("Salma");
  await page.getByLabel("Phone").fill("0612345678");

  await page.getByRole("link", { name: "Cancel", exact: true }).click();
  const discardDialog = page.getByRole("alertdialog", { name: "Discard your changes?" });
  await expect(discardDialog).toBeVisible();
  await expect(discardDialog.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await discardDialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(discardDialog).toHaveCount(0);
  await expect(page.getByLabel("First name")).toHaveValue("Salma");
  await expect(page.getByLabel("Phone")).toHaveValue("0612345678");

  await clickMenuLink("Members");
  await expect(page.getByRole("dialog", { name: "Navigation" })).toHaveCount(0);
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(discardDialog).toHaveCount(0);
  await expect(page.getByLabel("First name")).toHaveValue("Salma");

  const beforeUnload = page.waitForEvent("dialog", (dialog) => dialog.type() === "beforeunload");
  await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
  const unloadDialog = await beforeUnload;
  await unloadDialog.dismiss();
  await expect(page.getByLabel("First name")).toHaveValue("Salma");

  await page.getByLabel("First name").fill("");
  await page.getByLabel("Phone").fill("");
  let revertedUnload = 0;
  const onReverted = async (dialog: import("@playwright/test").Dialog) => {
    if (dialog.type() === "beforeunload") {
      revertedUnload++;
      await dialog.accept();
    }
  };
  page.on("dialog", onReverted);
  await page.reload();
  expect(revertedUnload, "reverted form triggers no beforeunload warning").toBe(0);
  page.off("dialog", onReverted);

  await page.getByLabel("Site").selectOption(JOURNEY_SITES.primary.id);
  await page.getByLabel("First name").fill("Nadia");
  await page.getByLabel("Last name").fill(`Unsaved628-${stamp}`);
  await page.getByLabel("Plan").selectOption(planId);
  await expect(page.getByLabel("Plan").locator("option:checked")).toHaveText(`Unsaved 628 Plan ${stamp} · 1 250,00 MAD`);
  await expect(page.getByTestId("register-preview")).toContainText("Amount: 1 250,00 MAD");
  await page.getByRole("button", { name: /Confirm/ }).click();
  const receiptDialog = page.getByRole("dialog", { name: "Member registered" });
  await expect(receiptDialog).toBeVisible({ timeout: 20_000 });
  await expect(receiptDialog).toContainText("1,250.00 MAD");
  await receiptDialog.getByRole("button", { name: "Register another member" }).click();
  await expect(receiptDialog).toHaveCount(0);
  await expect(page.getByLabel("First name")).toHaveValue("");
  await clickMenuLink("Members");
  await expect(discardDialog).toHaveCount(0);
  await expect(page).toHaveURL(membersPath);

  await page.goto(plansNewPath);
  await expect(page.getByRole("heading", { name: "Add plan" })).toBeVisible();
  await page.getByLabel("Plan name").fill("Full Page Plan");
  await clickMenuLink("Members");
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(membersPath);
});

test("Register & collect cash never blocks logout, session changes or browser Back", async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const orgId = JOURNEY_ORGANIZATIONS.primary.id;
  const registerPath = `/dashboard/members/register?organization=${encodeURIComponent(orgId)}`;
  const membersPath = `/dashboard/members?organization=${encodeURIComponent(orgId)}`;
  const stamp = randomUUID().slice(0, 8);
  const planId = randomUUID();
  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
    VALUES ('${planId}', '${orgId}', 'Unsaved 628 Logout Plan ${stamp}', 1, 250)
  `);

  await signIn(page, owner);
  await page.goto(membersPath);
  await page.goto(registerPath);
  await page.getByLabel("First name").fill("BackTest");
  await page.goBack();
  await expect(page).toHaveURL(membersPath);
  await expect(page.getByRole("alertdialog", { name: "Discard your changes?" })).toHaveCount(0);

  await page.goto(registerPath);
  await page.getByLabel("First name").fill("LogoutTest");
  let unexpectedUnload = 0;
  const onUnexpected = async (dialog: import("@playwright/test").Dialog) => {
    if (dialog.type() === "beforeunload") {
      unexpectedUnload++;
      await dialog.accept();
    }
  };
  page.on("dialog", onUnexpected);
  await signOut(page);
  await expect(page).toHaveURL(new URL("/", page.url()).href);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Votre salle");
  await expect(page.getByRole("link", { name: "Demander une démo" }).first()).toBeVisible();
  expect(unexpectedUnload, "logout never triggers beforeunload").toBe(0);
  page.off("dialog", onUnexpected);

  await signIn(page, owner);
  await page.goto(registerPath);
  await page.getByLabel("First name").fill("OtherTabSession");
  page.on("dialog", onUnexpected);
  const secondPage = await page.context().newPage();
  await secondPage.goto("/logout");
  await signIn(secondPage, JOURNEY_FIXTURES.manager);
  await secondPage.close();
  await expect(page.getByLabel("First name")).toHaveCount(0, { timeout: 20_000 });
  expect(unexpectedUnload, "session change reload never triggers beforeunload").toBe(0);
  page.off("dialog", onUnexpected);
});

registrationTest("an uncertain registration asks before Check the member list leaves and keeps the same-checkout retry", async ({ page, acceptance, traffic }) => {
  const { harness } = acceptance;
  const owner = JOURNEY_FIXTURES.owner;
  const organization = randomUUID();
  const site = randomUUID();
  const plan = randomUUID();
  const registerPath = `/dashboard/members/register?organization=${organization}`;
  const membersPath = `/dashboard/members?organization=${organization}`;
  harness.adminSql(`
    INSERT INTO app.organizations(id, name, slug, status) VALUES ('${organization}', 'Uncertain link test', 'uncertain-${organization}', 'active');
    INSERT INTO app.staff_memberships(organization_id, auth_user_id, role) VALUES ('${organization}', '${owner.userId}', 'owner');
    INSERT INTO app.sites(id, organization_id, name, timezone) VALUES ('${site}', '${organization}', 'Uncertain site', 'Africa/Casablanca');
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price) VALUES ('${plan}', '${organization}', 'Monthly', 1, 300);
  `);
  await signIn(page, owner);
  await page.goto(registerPath);
  const registrationKey = page.locator('input[name="idempotencyKey"]');
  await expect(registrationKey).toHaveValue(/^[0-9a-f-]{36}$/i);
  const keyBeforeUnknown = await registrationKey.inputValue();
  await page.getByLabel("Site", { exact: true }).selectOption(site);
  await page.getByLabel("Plan", { exact: true }).selectOption(plan);
  await page.getByLabel("First name", { exact: true }).fill("Uncertain");
  await page.getByLabel("Last name", { exact: true }).fill("Link");
  const postsBefore = traffic.registrationPosts;
  traffic.failNextRegistration = true;
  await page.getByRole("button", { name: "Confirm Cash Received" }).click();
  const retryButton = page.getByRole("button", { name: "Retry the same collection" });
  await expect(retryButton).toBeVisible();
  const checkList = page.getByRole("link", { name: "Check the member list" });
  await expect(checkList).toBeVisible();

  await checkList.click();
  const discardDialog = page.getByRole("alertdialog", { name: "Discard your changes?" });
  await expect(discardDialog).toBeVisible();
  await expect(discardDialog).toContainText("What you entered in this form will be lost.");
  await discardDialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(discardDialog).toHaveCount(0);
  await expect(page).toHaveURL(registerPath);
  await expect(retryButton).toBeVisible();
  await expect(registrationKey).toHaveValue(keyBeforeUnknown);
  await expect(page.getByLabel("First name", { exact: true })).toHaveValue("Uncertain");

  await retryButton.click();
  await expect(page.getByRole("dialog", { name: "Member registered" })).toBeVisible();
  expect(traffic.registrationPosts - postsBefore).toBe(2);
  expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
});
