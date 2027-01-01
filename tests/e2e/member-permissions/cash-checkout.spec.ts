import { createHash, randomUUID } from "node:crypto";
import { captureProofScreenshot } from "../proof-screenshot.ts";
import type { Locator, Page } from "@playwright/test";
import { expect, noCustomActionsTest as test, test as defaultActionsTest } from "./journey-fixtures.ts";
import { choosePayment, oneMonthEnd, searchMember, signIn, signOut } from "./browser-steps.ts";
import { FIXTURE_PASSWORD } from "./local-auth-server.ts";
import { JOURNEY_FIXTURES, JOURNEY_ORGANIZATIONS, JOURNEY_SITES, LOCAL_API_URL } from "./local-harness.ts";

const siteToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date());
const frenchDate = (value: string) => value.split("-").reverse().join("/");
async function expectPhoneCard(page: Page, row: Locator, controls: string[]) {
  const original = page.viewportSize();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const header = page.locator("thead").filter({ has: page.getByRole("columnheader") });
    await expect(header.getByRole("columnheader"), "every cell keeps its accessible header").toHaveCount(await row.locator("td").count());
    await expect(header).toHaveCSS("position", "absolute");
    await expect(header).toHaveCSS("overflow", "hidden");
    const headerBox = (await header.boundingBox())!;
    expect(headerBox.width, `the header takes no visible width at ${width}px`).toBeLessThanOrEqual(1);
    expect(headerBox.height, `the header takes no visible height at ${width}px`).toBeLessThanOrEqual(1);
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

const activePlanPath = "/membership-plans?limit=100&offset=0&isActive=true&include=offers";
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

cashCopyTest("Members cash actions use consistent French for Staff and Owner", async ({ page, acceptance, cashCopyRequests }, testInfo) => {
  const { harness } = acceptance;
  const { manager, owner } = JOURNEY_FIXTURES;
  const organization = randomUUID();
  const site = randomUUID();
  const staffMembership = randomUUID();
  const plan = randomUUID();
  const membersPath = `/dashboard/members?organization=${organization}`;
  const registerPath = `/dashboard/members/register?organization=${organization}`;
  const cashCodeName = /^Mon code de caisse$/;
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
    const header = page.locator("header").filter({ has: page.getByRole("heading", { name: "Membres", exact: true }) });
    const codeButton = header.getByRole("button", { name: cashCodeName });
    const registerLink = header.getByRole("link", { name: "Nouveau membre et encaissement", exact: true });
    const addMember = header.getByRole("button", { name: "Ajouter un membre" });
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
    const password = dialog.getByLabel("Mot de passe Gymtrack", { exact: true });
    await expect(password).toBeFocused();
    labels[`${role} cash-code dialog`] = await dialog.getByRole("heading").textContent();
    await captureProofScreenshot(page, testInfo, `${role}-cash-code-dialog`, { fullPage: false });
    traffic[`${role} members and code dialog`] = cashCopyRequests.slice(listStart);
    if (actor === owner) {
      const setupStart = cashCopyRequests.length;
      const code = dialog.getByLabel("Nouveau code à 4 chiffres", { exact: true });
      const confirmation = dialog.getByLabel("Confirmer le nouveau code", { exact: true });
      const save = dialog.getByRole("button", { name: "Enregistrer mon code", exact: true });
      await password.fill("incorrect-fixture-password");
      await code.fill("5614");
      await confirmation.fill("5614");
      await save.click();
      const status = dialog.getByRole("status");
      await expect(status).toHaveText("Votre mot de passe n’a pas été confirmé.");
      labels["owner cash-code reauthentication error"] = await status.textContent();
      await password.fill(FIXTURE_PASSWORD);
      await code.fill("5614");
      await confirmation.fill("5614");
      await save.click();
      await expect(status).toHaveText("Votre code de caisse a été enregistré.");
      labels["owner cash-code confirmation"] = await status.textContent();
      await dialog.getByRole("button", { name: "Fermer", exact: true }).click();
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
    await expect(page.getByRole("heading", { name: "Nouveau membre et encaissement" })).toBeVisible();
    const registration = page.getByRole("dialog", { name: "Nouveau membre et encaissement" });
    await expect(registration).toBeVisible();
    await expect(registration.getByRole("link", { name: "Annuler" })).toHaveAttribute("href", membersPath);
    await expect.poll(() => registration.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.getByLabel("Formule", { exact: true }).selectOption(plan);
    traffic[`${role} registration navigation`] = cashCopyRequests.slice(registerStart);
    if (actor === owner) await captureProofScreenshot(page, testInfo, "owner-registration", { fullPage: false });
    if (actor === manager) {
      await captureProofScreenshot(page, testInfo, "staff-registration");
      harness.adminSql(`INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required, updated_by_auth_user_id)
        VALUES ('${organization}', true, '${owner.userId}');`);
      await page.getByLabel("Nom complet", { exact: true }).fill("Test Member");
      await choosePayment(page, "Encaisser");
      const recoveryStart = cashCopyRequests.length;
      await page.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
      const recovery = page.getByRole("alert").filter({ hasText: "Votre code de caisse n’est pas configuré." });
      await expect(recovery).toBeVisible();
      const setup = page.getByRole("button", { name: cashCodeName });
      await expect(setup).toBeVisible();
      labels["staff recovery button"] = await setup.textContent();
      labels["staff recovery hint"] = await page.locator("#register-pin-hint").textContent();
      labels["staff recovery alert"] = await recovery.textContent();
      await setup.scrollIntoViewIfNeeded();
      await captureProofScreenshot(page, testInfo, "staff-cash-code-recovery", { fullPage: false });
      await setup.press("Enter");
      await expect(dialog).toHaveCSS("pointer-events", "auto");
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(setup).toBeFocused();
      await expect(page).toHaveURL(registerPath);
      await expect(page.getByLabel("Nom complet", { exact: true })).toHaveValue("Test Member");
      traffic["staff registration recovery"] = cashCopyRequests.slice(recoveryStart);
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);

      await setup.press("Enter");
      await expect(dialog).toBeVisible();
      await dialog.getByLabel("Mot de passe Gymtrack").fill(FIXTURE_PASSWORD);
      await dialog.getByLabel("Nouveau code à 4 chiffres").fill("5614");
      await dialog.getByLabel("Confirmer le nouveau code").fill("5614");
      await dialog.getByRole("button", { name: "Enregistrer mon code" }).click();
      await expect(dialog.getByRole("status")).toHaveText("Votre code de caisse a été enregistré.");
      await dialog.getByRole("button", { name: "Fermer" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("alert").filter({ hasText: "Votre code de caisse n’est pas configuré." })).toHaveCount(0);
      await expect(page.getByRole("button", { name: cashCodeName })).toHaveCount(0);
      await expect(page.locator("#register-pin-hint")).toHaveText("Votre code de caisse personnel confirme cet encaissement.");
      await expect(page.getByLabel("Code de caisse (4 chiffres)")).toBeFocused();
      await expect(page.getByLabel("Nom complet", { exact: true })).toHaveValue("Test Member");
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);
      expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(0);

      await page.locator("#register-email").fill("cash-checkout@example.test");
      const tomorrow = new Date(`${siteToday()}T00:00:00Z`);
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      await page.locator("#register-startDate").fill(tomorrow.toISOString().slice(0, 10));
      const draft = await Promise.all(["site", "plan", "fullName", "phone", "email", "startDate"].map(async field => {
        const input = page.locator(`#register-${field}`);
        return { input, value: await input.inputValue() };
      }));
      const registrationKey = page.locator('input[name="idempotencyKey"]');
      await expect(registrationKey).toHaveValue(/^[0-9a-f-]{36}$/i);
      const keyBeforeRetry = await registrationKey.inputValue();
      const pinInput = page.getByLabel("Code de caisse (4 chiffres)");
      await pinInput.fill("0000");
      await page.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Code de caisse incorrect. Réessayez." })).toBeVisible();
      await expect(pinInput).toBeFocused();
      await expect(pinInput).toHaveValue("");
      for (const { input, value } of draft) await expect(input).toHaveValue(value);
      await expect(registrationKey).toHaveValue(keyBeforeRetry);
      await expect(page).toHaveURL(registerPath);
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);
      expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(0);

      await pinInput.fill("5614");
      await page.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
      const originalReceipt = page.getByRole("link", { name: "Voir le membre" });
      await expect(originalReceipt).toBeVisible();
      await expect(page.getByText(/Une inscription précédente n’est pas encore confirmée/)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Vérifier l’inscription" })).toHaveCount(0);
      const receiptHref = await originalReceipt.getAttribute("href");
      expect(receiptHref).toBeTruthy();
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
      expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(1);

      const storageKey = "gymtrack-register-attempt:" + createHash("sha256")
        .update(JSON.stringify([manager.userId, organization])).digest("hex");
      await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
      await expect(page.locator('[role="dialog"]')).toHaveCount(1);
      await expect(registration.getByRole("heading", { name: "Membre inscrit" })).toBeFocused();
      await captureProofScreenshot(page, testInfo, "staff-registration-receipt", { fullPage: false });
      await registration.getByRole("button", { name: "Inscrire un autre membre" }).click();
      await expect(registration.getByLabel("Nom complet")).toBeFocused();
      await expect(registration.getByLabel("Nom complet")).toHaveValue("");
      await expect(registration.locator("#register-email")).toHaveValue("");
      await expect(registrationKey).not.toHaveValue(keyBeforeRetry);
      await registration.getByLabel("Formule", { exact: true }).selectOption(plan);
      await choosePayment(registration, "Encaisser");
      await expect(pinInput).toHaveValue("");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Abandonner", exact: true }).click();
      await expect(page).toHaveURL(membersPath);
      await expect(registerLink).toBeFocused();
      await page.goto("/dashboard/members?organization=" + organization);
      await page.goto(registerPath);
      await expect(registrationKey).toHaveValue(/^[0-9a-f-]{36}$/i);
      await expect(registrationKey).not.toHaveValue(keyBeforeRetry);
      await expect(page.getByText(/Une inscription précédente n’est pas encore confirmée/)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Choisir le paiement" })).toBeVisible();

      await page.evaluate(({ key, attempt }) => sessionStorage.setItem(key, attempt), { key: storageKey, attempt: keyBeforeRetry });
      await page.reload();
      await expect(registrationKey).toHaveValue(keyBeforeRetry);
      await expect(page.getByText(/Une inscription précédente n’est pas encore confirmée/)).toBeVisible();
      async function restoreDraft() {
        for (const { input, value } of draft) {
          if (await input.evaluate(element => element.matches('input[type="hidden"]'))) await expect(input).toHaveValue(value);
          else if (await input.evaluate(element => element.tagName === "SELECT")) await input.selectOption(value);
          else await input.fill(value);
        }
      }
      await restoreDraft();
      await choosePayment(page, "Encaisser");
      await pinInput.fill("0000");
      await page.getByRole("button", { name: "Reprendre l’inscription précédente" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Code de caisse incorrect. Réessayez." })).toBeVisible();
      await page.reload();
      await expect(registrationKey).toHaveValue(keyBeforeRetry);
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
      expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(1);
      await page.getByRole("button", { name: "Vérifier l’inscription" }).click();
      await expect(originalReceipt).toHaveAttribute("href", receiptHref ?? "");
      await expect(page.getByText(/Une inscription précédente n’est pas encore confirmée/)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Reprendre l’inscription précédente" })).toHaveCount(0);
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
        await expect(page.getByText("Aucune formule active", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Vérifier l’inscription" }).click();
        const acknowledge = page.getByRole("button", { name: "Voir le membre" });
        await expect(acknowledge).toBeVisible();
        expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
        expect(harness.queryRows(`SELECT id FROM app.customers WHERE organization_id='${organization}'`)).toHaveLength(1);
        await acknowledge.click();
        await expect(page).toHaveURL(receiptHref ?? "");
        await page.goto(registerPath);
        await expect(page.getByRole("button", { name: "Vérifier l’inscription" })).toHaveCount(0);
      } finally {
        harness.adminSql(`UPDATE app.membership_plans SET is_active=true WHERE id='${plan}';`);
      }
    }
    if (actor === owner) {
      const refreshWarning = page.waitForEvent("dialog", (warning) => warning.type() === "beforeunload");
      await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
      await (await refreshWarning).dismiss();
      await expect(registration.getByLabel("Formule", { exact: true })).toHaveValue(plan);
      await registration.getByRole("button", { name: "Fermer la fenêtre" }).click();
      await page.getByRole("button", { name: "Abandonner", exact: true }).click();
      await expect(page).toHaveURL(membersPath);
    }
    await signOut(page);
    await expect(page).toHaveURL(/\/$/);
  }

  await testInfo.attach("cash-action-api-requests", { body: JSON.stringify(traffic), contentType: "application/json" });
  await test.step("use the same French label on both cash-code entry points", () => {
    expect(labels, "Members and recovery use the same French cash-code action").toEqual({
      "staff cash-code button": "Mon code de caisse",
      "staff cash-code dialog": "Mon code de caisse",
      "staff recovery button": "Mon code de caisse",
      "staff recovery hint": expect.stringContaining("Mon code de caisse"),
      "staff recovery alert": expect.stringContaining("Mon code de caisse"),
      "owner cash-code button": "Mon code de caisse",
      "owner cash-code dialog": "Mon code de caisse",
      "owner cash-code reauthentication error": "Votre mot de passe n’a pas été confirmé.",
      "owner cash-code confirmation": "Votre code de caisse a été enregistré.",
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
  await expect(page.getByRole("heading", { name: "Nouveau membre et encaissement" })).toBeVisible();
  await test.step("show the staff plan blocker before personal information", async () => {
    await captureProofScreenshot(page, testInfo, "staff-without-active-plans");
    await expect(page.getByRole("heading", { name: "Aucune formule active" }), "the plan blocker appears before personal information").toBeVisible();
  });
  await expect(page.getByText("Demandez au propriétaire d’ajouter ou de réactiver une formule", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Ouvrir les formules" })).toHaveCount(0);
  await expect(page.getByLabel("Nom complet", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Choisir le paiement" })).toHaveCount(0);
  expect(traffic.planRequests.slice(planRequestsBeforeRegistration), "the blocked navigation makes one active plan request").toEqual([activePlanPath]);
  expect(traffic.registrationPosts, "the blocked Staff flow sends no registration mutation").toBe(0);
  expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);

  await signOut(page);
  await expect(page).toHaveURL(/\/$/);
  harness.adminSql(`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, is_active)
    VALUES ('${plan}', '${organization}', 'Monthly', 1, 300, false);`);
  await signIn(page, owner);
  await page.goto(registerPath);
  await expect(page.getByRole("heading", { name: "Aucune formule active" })).toBeVisible();
  await captureProofScreenshot(page, testInfo, "owner-with-inactive-plan");
  await page.getByRole("link", { name: "Ouvrir les formules" }).click();
  await expect(page).toHaveURL(`/dashboard/plans?organization=${organization}`);
  await expect(page.getByRole("heading", { name: "Formules", exact: true })).toBeVisible();

  traffic.failCatalog = true;
  await page.goto(registerPath);
  await expect(page.getByRole("heading", { name: "Membres indisponibles" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Aucune formule active" })).toHaveCount(0);
  traffic.failCatalog = false;

  harness.adminSql(`UPDATE app.membership_plans SET is_active=true WHERE id='${plan}';`);
  const planRequestsBeforeOwnerRegistration = traffic.planRequests.length;
  await page.goto(registerPath);
  await page.getByLabel("Site", { exact: true }).selectOption(site);
  await page.getByLabel("Formule", { exact: true }).selectOption(plan);
  expect(traffic.planRequests.slice(planRequestsBeforeOwnerRegistration), "changing site uses the already loaded plan catalog").toEqual([activePlanPath]);
  await page.getByLabel("Nom complet", { exact: true }).fill("Test Registration");
  await choosePayment(page, "Encaisser");
  harness.adminSql(`UPDATE app.membership_plans SET is_active=false WHERE id='${plan}';`);
  await page.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "La formule a changé pendant la saisie." }))
    .toContainText("Cette formule est inactive : choisissez une autre formule.");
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
  await page.getByLabel("Formule", { exact: true }).selectOption(plan);
  await page.getByLabel("Nom complet", { exact: true }).fill("Test Registration");
  await choosePayment(page, "Encaisser");
  traffic.failNextRegistration = true;
  await page.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
  const retryButton = page.getByRole("button", { name: "Réessayer le même encaissement" });
  await expect(retryButton).toBeVisible();
  expect(await page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBe(keyBeforeUnknown);
  await retryButton.click();
  await expect(page.getByRole("link", { name: "Voir le membre" })).toBeVisible();
  await expect(page.getByText(/Une inscription précédente n’est pas encore confirmée/)).toHaveCount(0);
  await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), storageKey)).toBeNull();
  expect(traffic.registrationPosts).toBe(3);
  expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
  await page.goto(registerPath);
  await expect(registrationKey).toHaveValue(/^[0-9a-f-]{36}$/i);
  await expect(registrationKey).not.toHaveValue(keyBeforeUnknown);
  await expect(page.getByText(/Une inscription précédente n’est pas encore confirmée/)).toHaveCount(0);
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
    expect((await patch("/payments/cash-pin-policy", { cashPinRequired: true })).status()).toBe(200);
    await page.goto("/dashboard/staff?organization=" + org);
    const disable = page.getByRole("button", { name: "Désactiver le code de caisse", exact: true });
    const confirmation = page.getByRole("dialog", { name: "Désactiver le code de caisse ?" });
    await disable.click();
    await confirmation.getByRole("button", { name: "Annuler" }).click();
    await expect(confirmation).toHaveCount(0);
    expect(harness.queryRows(`SELECT cash_pin_required FROM app.organization_cash_settings WHERE organization_id='${org}'`))
      .toEqual([{ cash_pin_required: true }]);
    await disable.click();
    await confirmation.getByRole("button", { name: "Confirmer la désactivation" }).click();
    await page.getByRole("button", { name: "Activer le code de caisse", exact: true }).click();
    await expect(disable).toBeEnabled();
    await page.goto("/dashboard/deadlines?organization=" + org + "&view=overdue");
    const row = page.getByRole("row").filter({ hasText: "01/01/2020" });
    await expect(row).toBeVisible();
    expect((await post("/payments/cash-code", { pin, password: "incorrect-password" })).status()).toBe(403);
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
    await choosePayment(dialog, "Encaisser");
    await dialog.getByLabel("Code de caisse", { exact: true }).fill(pin);
    await dialog.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
    await expect(dialog.getByText(/Abonnement renouvelé du/)).toBeVisible();
    const end = oneMonthEnd(start);
    await expect(dialog.getByText(new RegExp(frenchDate(start) + " au " + frenchDate(end)))).toBeVisible();
    await expect(dialog.getByText("Reçu d’encaissement")).toBeVisible();
    await dialog.getByRole("button", { name: "Fermer" }).click();
    expect((await post("/membership-deadlines/" + membership + "/renewal",
      { planId: plan, startDate: start, endDate: end, price: "300.00", payment: "cash", pin })).status()).toBe(409);
    expect(harness.queryRows(`SELECT id FROM app.memberships WHERE customer_id='${member}'`)).toHaveLength(2);
    expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${org}'`)).toHaveLength(1);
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
    await expect(dialog.getByRole("heading", { name: "Annuler le paiement" })).toBeVisible();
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
  await expectPhoneCard(page, dueRow, ["Assistantpay Member", "Encaisser", "Renouveler", "Rappel WhatsApp"]);
  const reminder = dueRow.getByRole("button", { name: "Rappel WhatsApp", exact: true });
  const messageDialog = page.getByRole("dialog", { name: "Message WhatsApp" });
  await page.context().route("https://wa.me/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>WhatsApp</title>" }));
  await reminder.click();
  await expect(messageDialog).toContainText("Assistantpay Member");
  const messageText = messageDialog.getByLabel("Message", { exact: true });
  await expect(messageText).toHaveValue(/Collector credit test/);
  await expect(messageText).toHaveValue(/100,00\sMAD/);
  await messageDialog.getByLabel("Langue du message").selectOption({ label: "English" });
  await expect(messageText).toHaveValue(/^Hello Assistantpay,/);
  await messageText.fill("Salut 💪\nسلام");
  await messageDialog.getByLabel("Langue du message").selectOption({ label: "Darija" });
  await page.getByRole("alertdialog").getByRole("button", { name: "Continuer la saisie" }).click();
  await expect(messageText, "typed words stay until the person agrees").toHaveValue("Salut 💪\nسلام");
  const whatsappOpened = page.context().waitForEvent("page");
  await messageDialog.getByRole("button", { name: "Ouvrir WhatsApp", exact: true }).click();
  const whatsapp = await whatsappOpened;
  await whatsapp.waitForURL(/^https:\/\/wa\.me\/212600000644\?/);
  expect(new URL(whatsapp.url()).searchParams.get("text")).toBe("Salut 💪\nسلام");
  await whatsapp.close();
  await page.keyboard.press("Escape");
  await expect(messageDialog).toHaveCount(0);
  await expect(reminder, "closing the message returns to its button").toBeFocused();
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
  await expect(page.locator("#register-site")).toHaveValue(site);
  await page.getByLabel("Formule", { exact: true }).selectOption(ownerPlan);
  await page.getByLabel("Nom complet", { exact: true }).fill("Ownerpay Member");
  await choosePayment(page, "Encaisser");
  await page.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
  await expect(page.getByRole("link", { name: "Voir le membre" })).toBeVisible();

  await page.goto("/dashboard/payments?organization=" + org);
  const assistantRow = page.getByRole("row").filter({ hasText: "100,00 MAD" });
  const ownerRow = page.getByRole("row").filter({ hasText: "300,00 MAD" });
  await expect(assistantRow).toContainText("Assistant");
  await expect(assistantRow).not.toContainText("Auteur inconnu");
  await expect(ownerRow).toContainText("Propriétaire");
  await expect(ownerRow).not.toContainText("Auteur inconnu");
  const paidCodes = harness.queryRows(`SELECT p.amount_minor::text AS amount, c.member_code::text AS code
    FROM app.payments p JOIN app.membership_periods mp ON mp.id = p.membership_period_id JOIN app.customers c ON c.id = mp.customer_id
    WHERE p.organization_id = '${org}'`);
  for (const [row, amount] of [[assistantRow, "10000"], [ownerRow, "30000"]] as const) {
    const code = String(paidCodes.find(paid => paid.amount === amount)?.code);
    await expect(row.getByRole("cell", { name: code, exact: true }), "the payment shows the code of its member").toBeVisible();
  }
  await expectPhoneCard(page, ownerRow, ["Reçu 101", "Corriger", "Voir l’abonnement"]);

  await assistantRow.getByRole("button", { name: "Corriger", exact: true }).click();
  const correctionDialog = page.getByRole("dialog");
  await expect(correctionDialog.getByRole("heading", { name: "Annuler le paiement" })).toBeVisible();
  await correctionDialog.getByLabel("Motif de l’annulation").fill("Erreur signalée en test");
  await correctionDialog.getByRole("button", { name: "Confirmer l’annulation" }).click();
  await expect(correctionDialog.getByText("Paiement annulé. Le reçu d’origine est conservé et marqué comme inversé.")).toBeVisible();
  await expect(correctionDialog.getByText("À rendre : 100,00 MAD")).toBeVisible();
  await correctionDialog.getByRole("button", { name: "Pas encore rendu" }).click();
  await expect(correctionDialog).toHaveCount(0);

  await expect(page.getByRole("row").filter({ hasText: "100,00 MAD" })).toContainText("Assistant");
  await expect(page.getByRole("row").filter({ hasText: "100,00 MAD" })).toContainText("Inversé");
  await expect(page.getByRole("row").filter({ hasText: "100,00 MAD" })).toContainText("Erreur signalée en test");
  await expect(assistantRow, "the payment stays marked until the return is recorded").toContainText("À rendre : 100,00 MAD");
  await expectPhoneCard(page, assistantRow, ["Reçu 100", "Voir la correction"]);
  await expect(page.getByRole("row").filter({ hasText: "300,00 MAD" })).toContainText("Propriétaire");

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
  await page.getByRole("combobox", { name: "Encaissé par" }).fill("Propriétaire");
  const ownerOption = page.getByRole("option", { name: /Propriétaire/ });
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
      const renewalStatus = renewalDialog.locator('[role="status"][aria-live="polite"]');
      const planSelect = renewalDialog.getByRole("combobox", { name: "Formule", exact: true });
      const startInput = renewalDialog.getByLabel("Date de début");
      await expect(planSelect).toHaveValue(plan);
      const start = await startInput.inputValue();
      await choosePayment(renewalDialog, "Encaisser");
      const renewalPin = renewalDialog.getByLabel("Code de caisse", { exact: true });
      await renewalPin.fill("0000");
      await renewalDialog.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
      await expect(renewalStatus).toHaveText("Code de caisse incorrect. Réessayez.");
      await expect(renewalPin).toBeFocused();
      await expect(planSelect).toHaveValue(plan);
      await expect(startInput).toHaveValue(start);
      expect(harness.queryRows(`SELECT id FROM app.memberships WHERE customer_id='${member}'`)).toHaveLength(1);
      expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);
      await renewalPin.fill(pin);
      await renewalDialog.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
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

defaultActionsTest("a cashier collects from the member popup and prepares only that receipt", async ({ page, acceptance }) => {
  const { manager: cashier, owner } = JOURNEY_FIXTURES;
  const { harness } = acceptance;
  const organizationId = randomUUID(), siteId = randomUUID(), role = randomUUID(), staff = randomUUID();
  const stamp = randomUUID().slice(0, 8);
  const member = randomUUID(), plan = randomUUID(), membership = randomUUID(), older = randomUUID(), unpaid = randomUUID(), olderPayment = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${organizationId}','Popup cash test','popup-cash-${organizationId}','active');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${siteId}','${organizationId}','Popup cash site','Africa/Casablanca');
    INSERT INTO app.staff_roles(id,organization_id,name,catalog_version) VALUES ('${role}','${organizationId}','Caissier',1);
    INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
      SELECT '${role}', unnest(ARRAY['members.create','members.read','memberships.create','memberships.read','payments.collect','periods.generate','periods.read','plans.read']);
    INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,custom_role_id) VALUES ('${staff}','${organizationId}','${cashier.userId}',NULL,'${role}');
    INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES ('${organizationId}','${staff}','${siteId}');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${organizationId}','Popup ${stamp}',1,300);
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone) VALUES ('${member}','${organizationId}','${siteId}','Caisse${stamp}','Member','+212600000791');
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${organizationId}','${siteId}','${member}','${plan}','2020-01-01','2020-02-29');
    INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor) VALUES
      ('${older}','${organizationId}','${siteId}','${member}','${membership}','2020-01-01','2020-02-01','2020-01-01',30000),
      ('${unpaid}','${organizationId}','${siteId}','${member}','${membership}','2020-02-01','2020-03-01','2020-02-01',30000);
    INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
      VALUES ('${olderPayment}','${organizationId}','${older}',30000,now(),'${owner.userId}','${siteId}');
    INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES ('${organizationId}','${older}','${olderPayment}');`);
  try {
    await signIn(page, cashier);
    await page.goto(`/dashboard/members?organization=${organizationId}&q=Caisse${stamp}`);
    await page.getByRole("link", { name: "Voir le membre", exact: true }).click();
    const profile = page.getByRole("dialog", { name: "Fiche du membre", exact: true });
    await expect(profile.getByText("Votre rôle ne permet pas de voir les paiements.", { exact: true })).toBeVisible();
    await expect(profile.getByRole("button", { name: "Voir le reçu", exact: true }), "older receipts are not offered").toHaveCount(0);
    await profile.getByRole("region", { name: "Abonnement et paiement", exact: true }).getByRole("button", { name: "Encaisser", exact: true }).click();

    const checkout = page.getByRole("dialog").filter({ hasText: "Espèces ·" });
    await checkout.getByRole("button", { name: "Confirmer les 300,00 MAD" }).click();
    await expect(checkout.getByText("Paiement enregistré.")).toBeVisible();
    const [payment] = harness.queryRows(`SELECT p.id::text, r.receipt_number::text AS number FROM app.payments p JOIN app.payment_receipts r ON r.payment_id=p.id AND r.organization_id=p.organization_id WHERE p.membership_period_id='${unpaid}'`);
    await checkout.getByRole("button", { name: "Préparer le reçu WhatsApp", exact: true }).click();
    const receipt = checkout.getByRole("region", { name: "Reçu d’encaissement", exact: true });
    await expect(receipt.getByText(String(payment!.number), { exact: true })).toBeVisible();
    await expect(receipt).not.toContainText(String(payment!.id));
    await expect(receipt.getByText("01/02/2020 – 29/02/2020", { exact: true }), "the receipt names the paid period").toBeVisible();
    await expect(receipt.getByRole("button", { name: "Envoyer le reçu WhatsApp", exact: true })).toBeVisible();
    await checkout.getByRole("button", { name: "Fermer", exact: true }).click();

    await expect(profile.getByRole("region", { name: "Règlements", exact: true }).getByText("Payé", { exact: true }), "the profile shows the new state").toHaveCount(2);
    await expect(profile.getByRole("button", { name: "Encaisser", exact: true })).toHaveCount(0);
    await expect(profile.getByRole("button", { name: "Voir le reçu", exact: true })).toHaveCount(0);
    expect(harness.queryRows(`SELECT id FROM app.payments WHERE membership_period_id='${unpaid}'`)).toHaveLength(1);
  } finally {
    harness.adminSql(`UPDATE app.staff_memberships SET revoked_at=now() WHERE organization_id='${organizationId}';`);
  }
});

test("a confirmed reminder is saved once and warns a colleague who can still continue", async ({ page, browser, acceptance }) => {
  const { owner, manager } = JOURNEY_FIXTURES;
  const { harness } = acceptance;
  const org = randomUUID(), site = randomUUID(), staff = randomUUID(), member = randomUUID(), plan = randomUUID();
  const membership = randomUUID(), first = randomUUID(), second = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Reminder test','reminder-${org}','active');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Reminder site','Africa/Casablanca');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES ('${org}','${owner.userId}','owner');
    INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,display_name) VALUES ('${staff}','${org}','${manager.userId}','manager','Hamza');
    INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES ('${org}','${staff}','${site}');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone) VALUES ('${member}','${org}','${site}','Youssef','Member','+212600000793');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,300);
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${org}','${site}','${member}','${plan}','2020-01-01','2020-02-29');
    INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor) VALUES
      ('${first}','${org}','${site}','${member}','${membership}','2020-01-01','2020-02-01','2020-01-01',30000),
      ('${second}','${org}','${site}','${member}','${membership}','2020-02-01','2020-03-01','2020-02-01',30000);`);
  const saved = () => harness.queryRows(`SELECT kind, language, period_id::text AS period, sent_by_name AS sender FROM app.member_reminders WHERE organization_id = '${org}'`);
  const profileUrl = `/dashboard/members/${member}?organization=${org}`;
  const reminderOf = (on: Page, dueDate: string) => on.getByRole("region", { name: "Règlements", exact: true })
    .getByRole("listitem").filter({ hasText: dueDate }).getByRole("button", { name: "Rappel WhatsApp", exact: true });
  const openWhatsapp = async (on: Page) => {
    const opened = on.context().waitForEvent("page");
    await on.getByRole("dialog", { name: "Message WhatsApp" }).getByRole("button", { name: "Ouvrir WhatsApp", exact: true }).click();
    const whatsapp = await opened;
    await whatsapp.waitForURL(/^https:\/\/wa\.me\/212600000793\?/);
    await whatsapp.close();
  };
  const stubWhatsapp = (on: Page) => on.context().route("https://wa.me/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>WhatsApp</title>" }));

  await stubWhatsapp(page);
  await signIn(page, manager);
  await page.goto(profileUrl);
  await expect(page.getByText("Aucun rappel confirmé.", { exact: true })).toBeVisible();
  await reminderOf(page, "01/01/2020").click();
  const popup = page.getByRole("dialog", { name: "Message WhatsApp" });
  const question = popup.getByRole("group", { name: "Avez-vous envoyé le message ?" });
  await expect(popup).toBeVisible();
  await expect(question, "nothing is asked before WhatsApp opens").toHaveCount(0);

  await openWhatsapp(page);
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Pas envoyé", exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(popup.getByRole("button", { name: "Ouvrir WhatsApp", exact: true })).toBeFocused();
  expect(saved(), "the answer no saves nothing").toEqual([]);

  await openWhatsapp(page);
  await question.getByRole("button", { name: "Message envoyé", exact: true }).press("Enter");
  await expect(popup.getByRole("status").filter({ hasText: "Rappel enregistré." })).toBeVisible();
  await expect(question).toHaveCount(0);
  expect(saved()).toEqual([{ kind: "overdue", language: "fr", period: first, sender: "Hamza" }]);
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  const reminders = page.getByRole("region", { name: "Derniers rappels", exact: true });
  await expect(reminders.getByRole("listitem")).toHaveCount(1);
  await expect(reminders).toContainText("Paiement du 01/01/2020 · Français");
  await expect(reminders).toContainText("Envoi confirmé par Hamza");

  const colleague = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await stubWhatsapp(colleague);
    await signIn(colleague, owner);
    await colleague.goto(new URL(profileUrl, page.url()).href);
    await reminderOf(colleague, "01/02/2020").click();
    const warned = colleague.getByRole("dialog", { name: "Message WhatsApp" });
    await expect(warned.getByRole("status").filter({ hasText: /^Rappel envoyé par Hamza .* pour le paiement du 01\/01\/2020\. Vous pouvez continuer\.$/ })).toBeVisible();
    await expect.poll(() => colleague.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await openWhatsapp(colleague);
    await expect(warned.getByRole("group", { name: "Avez-vous envoyé le message ?" })).toBeVisible();
    await colleague.keyboard.press("Escape");
    await expect(warned).toHaveCount(0);
  } finally {
    await colleague.close();
  }
  expect(saved(), "closing the question saves nothing").toHaveLength(1);
});

test("three selected reminders are prepared one after another and summed up", async ({ page, acceptance }) => {
  const { owner } = JOURNEY_FIXTURES;
  const { harness } = acceptance;
  const org = randomUUID(), site = randomUUID(), plan = randomUUID();
  const names = ["Amina", "Brahim", "Chaima"];
  const members = names.map((name, index) => ({ name, id: randomUUID(), membership: randomUUID(), phone: index < 2 ? `'+21260000079${index}'` : "NULL", end: `2020-01-1${index}` }));
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Queue test','queue-${org}','active');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Queue site','Africa/Casablanca');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES ('${org}','${owner.userId}','owner');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,300);
    ${members.map(({ name, id, membership, phone, end }) => `
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone) VALUES ('${id}','${org}','${site}','${name}','Member',${phone});
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${org}','${site}','${id}','${plan}','2020-01-01','${end}');`).join("")}`);
  await page.context().route("https://wa.me/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>WhatsApp</title>" }));
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto(`/dashboard/deadlines?organization=${org}&view=expired`);
  await page.getByRole("checkbox", { name: "Sélectionner la page", exact: true }).check();
  await expect(page.getByRole("status").filter({ hasText: "3 membres sélectionnés" })).toBeVisible();
  const start = page.getByRole("button", { name: "Préparer les rappels (3)", exact: true });
  await start.press("Enter");

  const dialog = page.getByRole("dialog", { name: "Préparer les rappels" });
  const heading = (name: string | RegExp) => dialog.getByRole("heading", { level: 3, name });
  const message = dialog.getByLabel("Message", { exact: true });
  const next = dialog.getByRole("button", { name: "Suivant", exact: true });
  await expect(heading(/^(?:Amina|Brahim) Member · 1 sur 2$/)).toBeFocused();
  const [confirmedName, passedName] = (await heading(/1 sur 2/).innerText()).startsWith("Amina") ? ["Amina", "Brahim"] : ["Brahim", "Amina"];
  await expect(message).toHaveValue(new RegExp(`^Bonjour ${confirmedName},`));
  const opened = page.context().waitForEvent("page");
  await dialog.getByRole("button", { name: "Ouvrir WhatsApp", exact: true }).click();
  const whatsapp = await opened;
  await whatsapp.waitForURL(/^https:\/\/wa\.me\/21260000079\d\?/);
  await whatsapp.close();
  await dialog.getByRole("button", { name: "Message envoyé", exact: true }).press("Enter");
  await expect(dialog.getByRole("status").filter({ hasText: "Rappel enregistré." })).toBeVisible();
  await expect(next, "the next member is one key away").toBeFocused();

  await next.press("Enter");
  await expect(heading(`${passedName} Member · 2 sur 2`)).toBeFocused();
  await message.fill("Salut");
  await dialog.getByRole("button", { name: "Précédent", exact: true }).click();
  await expect(heading(`${confirmedName} Member · 1 sur 2`)).toBeFocused();
  await expect(dialog.getByText("Rappel confirmé.", { exact: true })).toBeVisible();
  await next.click();
  await expect(message, "a text survives going back").toHaveValue("Salut");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.getByRole("button", { name: "Passer", exact: true }).click();

  await expect(heading("Résumé")).toBeFocused();
  const confirmed = dialog.getByRole("region", { name: "Rappels confirmés (1)", exact: true });
  const passed = dialog.getByRole("region", { name: "Membres passés (1)", exact: true });
  await expect(confirmed.getByRole("listitem")).toHaveText([`${confirmedName} Member`]);
  await expect(passed.getByRole("listitem")).toHaveText([`${passedName} MemberPassé`]);
  await dialog.getByRole("button", { name: "Ajouter un numéro : Chaima Member", exact: true }).click();
  await dialog.getByLabel("Téléphone", { exact: true }).fill("06 00 00 07 92");
  await dialog.getByRole("button", { name: "Enregistrer le numéro", exact: true }).click();
  const prepare = dialog.getByRole("button", { name: "Préparer le message : Chaima Member", exact: true });
  await expect(prepare).toBeFocused();
  await prepare.press("Enter");
  await expect(heading("Chaima Member · 3 sur 3")).toBeFocused();
  await expect(message).toHaveValue(/^Bonjour Chaima,/);
  await next.click();
  await expect(passed).toHaveCount(0);
  await expect(dialog.getByRole("region", { name: "Membres passés (2)", exact: true })).toContainText("Sans confirmation");

  await dialog.getByRole("button", { name: "Fermer", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Continuer la saisie" }).click();
  await expect(dialog, "the edited text is not lost without a question").toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "Abandonner" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(start).toBeFocused();
  expect(harness.queryRows(`SELECT customer_id::text AS member FROM app.member_reminders WHERE organization_id = '${org}'`), "only the confirmed reminder is saved")
    .toEqual([{ member: members.find(({ name }) => name === confirmedName)!.id }]);
});

test("the owner writes the Darija reminder of the gym, uses it for a member, restores it, and the manager is refused", async ({ page, acceptance }) => {
  const { owner, manager } = JOURNEY_FIXTURES;
  const { harness } = acceptance;
  const org = randomUUID(), site = randomUUID(), staff = randomUUID(), member = randomUUID(), plan = randomUUID(), membership = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Texts test','texts-${org}','active');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Texts site','Africa/Casablanca');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name) VALUES ('${org}','${owner.userId}','owner','Karim Alaoui');
    INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role) VALUES ('${staff}','${org}','${manager.userId}','manager');
    INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES ('${org}','${staff}','${site}');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone) VALUES ('${member}','${org}','${site}','Amina','Member','+212600000730');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,300);
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${org}','${site}','${member}','${plan}','2020-01-01','2020-01-31');`);
  const saved = () => harness.queryRows(`SELECT message, language, body, closing FROM app.organization_message_texts WHERE organization_id = '${org}'`);
  const settings = `/dashboard/messages?organization=${org}`;
  const template = "Salam {prenom} 💪\nسلام, twa7chnak f {salle}!";
  const form = page.getByRole("region", { name: "Invitation à revenir", exact: true });
  const text = form.getByLabel("Texte du message", { exact: true });
  const choose = async () => {
    await page.getByRole("list", { name: "Messages de la salle" }).getByRole("button", { name: /^Invitation à revenir/ }).press("Enter");
    await expect(form.getByRole("heading", { name: "Invitation à revenir" })).toBeFocused();
    await form.getByLabel("Langue du message").selectOption({ label: "Darija" });
  };

  await page.setViewportSize({ width: 390, height: 844 });
  await page.context().route("https://wa.me/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>WhatsApp</title>" }));
  await signIn(page, owner);
  await page.goto(settings);
  await choose();
  await expect(form.getByText("Texte par défaut", { exact: true })).toBeVisible();
  await text.fill("Salam {unknown}");
  await form.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("{unknown}");
  await expect(text, "a refused text stays").toHaveValue("Salam {unknown}");
  expect(saved()).toEqual([]);
  await text.fill(template);
  await expect(form.getByRole("region", { name: "Aperçu" })).toContainText("Salam Fatima 💪");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await form.getByRole("button", { name: "Enregistrer", exact: true }).press("Enter");
  await expect(form.getByRole("status")).toHaveText("Texte enregistré.");
  expect(saved()).toEqual([{ message: "comeback", language: "darija", body: template, closing: null }]);

  const openReminder = async () => {
    await page.goto(`/dashboard/deadlines?organization=${org}&view=expired`);
    await page.getByRole("row").filter({ hasText: "Amina" }).getByRole("button", { name: "Rappel WhatsApp", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Message WhatsApp" });
    await expect(dialog.getByLabel("Message", { exact: true }), "the French text did not change").toHaveValue(/^Bonjour Amina,/);
    await dialog.getByLabel("Langue du message").selectOption({ label: "Darija" });
    return dialog;
  };
  const dialog = await openReminder();
  const filled = "Salam Amina 💪\nسلام, twa7chnak f Texts test!";
  await expect(dialog.getByLabel("Message", { exact: true })).toHaveValue(filled);
  const opened = page.context().waitForEvent("page");
  await dialog.getByRole("button", { name: "Ouvrir WhatsApp", exact: true }).click();
  const whatsapp = await opened;
  await whatsapp.waitForURL(/^https:\/\/wa\.me\/212600000730\?/);
  expect(new URL(whatsapp.url()).searchParams.get("text")).toBe(filled);
  await whatsapp.close();

  await page.goto(settings);
  await choose();
  await expect(text).toHaveValue(template);
  await form.getByRole("button", { name: "Rétablir le texte par défaut", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Rétablir le texte par défaut ?" });
  await confirmation.getByRole("button", { name: "Rétablir", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(form.getByRole("status")).toHaveText("Texte par défaut rétabli.");
  expect(saved()).toEqual([]);
  await expect((await openReminder()).getByLabel("Message", { exact: true })).toHaveValue(/^Salam Amina, l'abonnement/);

  await page.goto(`/dashboard/history?organization=${org}`);
  await expect(page.getByRole("row", { name: /a modifié le message « Invitation à revenir » \(Darija\)/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /a rétabli le texte par défaut du message « Invitation à revenir » \(Darija\)/ })).toBeVisible();

  await signOut(page);
  await expect(page).toHaveURL(/\/$/);
  await signIn(page, manager);
  await page.goto(settings);
  await expect(page.getByText("Votre rôle ne donne pas accès à la page Messages WhatsApp.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Texte du message" })).toHaveCount(0);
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
    const dialog = page.getByRole("dialog", { name: "Annuler le paiement" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Motif de l’annulation").fill("Erreur signalée en test");
    await dialog.getByLabel("Code de caisse", { exact: true }).fill(pin);
    await dialog.getByRole("button", { name: "Confirmer l’annulation" }).click();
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
    await expect(dialog.getByLabel("Motif de l’annulation")).toHaveValue("Erreur signalée en test");

    await dialog.getByLabel("Code de caisse", { exact: true }).fill(pin);
    await dialog.getByRole("button", { name: "Confirmer l’annulation" }).click();
    await expect(page.getByRole("dialog", { name: "Paiement annulé" }).getByText("Paiement annulé. Le reçu d’origine est conservé et marqué comme inversé.")).toBeVisible();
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
  await expect(page.getByRole("heading", { name: "Inscription indisponible" })).toBeVisible();
  await expect(page.getByText("Ce rôle ne permet pas d’inscrire un membre avec un abonnement. Demandez au propriétaire de la salle de vérifier les droits de votre rôle.")).toBeVisible();
  await expect(page.getByLabel(/code de caisse/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /code de caisse/i })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Retour au tableau de bord" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Retour aux membres" })).toBeVisible();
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
  await expect(page.getByText("Aucune personne dans l’équipe", { exact: true })).toBeVisible();
  const addStaff = page.getByRole("button", { name: "Ajouter une personne", exact: true });
  await expect(addStaff, "the header and the empty team both offer the add button").toHaveCount(2);
  await addStaff.last().click();
  await page.getByLabel("Rôle personnalisé").selectOption("cashier");
  await expect(page.getByText(/Permet de créer la période/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Créer le compte" })).toBeDisabled();
  await page.getByLabel("Site A", {exact:true}).check();
  await page.getByRole("button", {name:"Annuler",exact:true}).click();
  await page.getByRole("alertdialog", {name:"Abandonner vos modifications ?",exact:true}).getByRole("button", {name:"Abandonner",exact:true}).click();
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
  await page.getByLabel("Nom", {exact:true}).fill("Third cashier");
  await page.getByLabel("E-mail", {exact:true}).fill(`third-${randomUUID()}@example.test`);
  await page.getByLabel("Rôle personnalisé").selectOption("cashier");
  await page.getByLabel("Site A", {exact:true}).check();
  await page.getByRole("button", {name:"Créer le compte"}).click();
  const cashierDialog = page.getByRole("dialog", { name: "Compte créé" });
  await expect(cashierDialog).toBeVisible();
  await expect(cashierDialog).toContainText("Third cashier");
  await cashierDialog.getByRole("button", { name: "Fermer", exact: true }).click();
  await expect(cashierDialog).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Personnes de l’équipe" }).getByRole("link", { name: /Third cashier/ })).toBeVisible();
  await expect(addStaff, "focus returns to the remaining button").toBeFocused();
  expect(roles()).toHaveLength(1);
  const [row] = harness.queryRows(`SELECT auth_user_id FROM private.staff_provisioning_operations WHERE organization_id='${organization}' AND contact_email='${email}'`);
  const identity = {email, userId:String(row?.auth_user_id)};
  await page.goto("/logout");
  const temporary = mail.credentialFor(email);
  await signIn(page, identity, temporary);
  await page.getByLabel("Mot de passe temporaire actuel").fill(temporary);
  const replacement = `Changed-${randomUUID()}!`;
  await page.getByLabel("Nouveau mot de passe",{exact:true}).fill(replacement);
  await page.getByLabel("Confirmer le nouveau mot de passe").fill(replacement);
  await page.getByRole("button",{name:"Modifier le mot de passe"}).click();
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
  const renewed = await post(renewal,{planId,startDate:defaultStart,endDate:oneMonthEnd(defaultStart),price:"300.00",collectCash:true});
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
  await page.getByRole("button", { name: "Ajouter une personne", exact: true }).first().click();
  await page.getByLabel("Rôle personnalisé").selectOption("cashier");
  await expect(page.getByText("Aucun site actif.")).toBeVisible();
  await expect(page.getByRole("listitem").filter({hasText:"Créer des périodes de règlement"})).toContainText("(indisponible)");
  await expect(page.getByRole("button",{name:"Créer le compte"})).toBeDisabled();
});

test("Register & collect asks before leaving unsaved entries, handles refresh, receipt popup and full-page dialog forms", async ({ page, acceptance }) => {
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
    const toggle = page.getByRole("button", { name: "Ouvrir le menu" });
    if (await toggle.isVisible()) {
      await toggle.click();
      await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
    }
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    const nav = (await drawer.isVisible()) ? drawer : page.getByRole("complementary", { name: "Menu latéral" });
    await nav.getByRole("link", { name, exact: true }).click();
  };

  await signIn(page, owner);
  await page.goto(registerPath);
  await expect(page.getByLabel("Nom complet")).toBeVisible();

  await page.getByRole("link", { name: "Annuler", exact: true }).click();
  await expect(page).toHaveURL(membersPath);

  await page.goto(registerPath);
  await page.getByLabel("Nom complet").fill("Salma");
  await page.getByLabel("Téléphone").fill("0612345678");

  await page.getByRole("link", { name: "Annuler", exact: true }).click();
  const discardDialog = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" });
  await expect(discardDialog).toBeVisible();
  await expect(discardDialog.getByRole("button", { name: "Continuer la saisie" })).toBeFocused();
  await discardDialog.getByRole("button", { name: "Continuer la saisie" }).click();
  await expect(discardDialog).toHaveCount(0);
  await expect(page.getByLabel("Nom complet")).toHaveValue("Salma");
  await expect(page.getByLabel("Téléphone")).toHaveValue("0612345678");

  await clickMenuLink("Membres");
  await expect(page.getByRole("dialog", { name: "Navigation" })).toHaveCount(0);
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole("button", { name: "Continuer la saisie" }).click();
  await expect(discardDialog).toHaveCount(0);
  await expect(page.getByLabel("Nom complet")).toHaveValue("Salma");

  const beforeUnload = page.waitForEvent("dialog", (dialog) => dialog.type() === "beforeunload");
  await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
  const unloadDialog = await beforeUnload;
  await unloadDialog.dismiss();
  await expect(page.getByLabel("Nom complet")).toHaveValue("Salma");

  await page.getByLabel("Nom complet").fill("");
  await page.getByLabel("Téléphone").fill("");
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
  await page.getByLabel("Nom complet").fill(`Nadia Unsaved628-${stamp}`);
  await page.getByLabel("Formule").selectOption(planId);
  await expect(page.getByLabel("Formule").locator("option:checked")).toHaveText(`Unsaved 628 Plan ${stamp} · 1 250,00 MAD`);
  await expect(page.getByTestId("register-preview")).toContainText("Montant : 1 250,00 MAD");
  await choosePayment(page, "Encaisser");
  await page.getByRole("button", { name: "Encaisser · 1 250,00 MAD", exact: true }).click();
  const receiptDialog = page.getByRole("dialog", { name: "Membre inscrit" });
  await expect(receiptDialog).toBeVisible({ timeout: 20_000 });
  await expect(receiptDialog).toContainText("1 250,00 MAD");
  await receiptDialog.getByRole("button", { name: "Inscrire un autre membre" }).click();
  await expect(receiptDialog).toHaveCount(0);
  await expect(page.getByLabel("Nom complet")).toHaveValue("");
  await clickMenuLink("Membres");
  await expect(discardDialog).toHaveCount(0);
  await expect(page).toHaveURL(membersPath);

  await page.goto(plansNewPath);
  await expect(page.getByRole("heading", { name: "Ajouter une formule" })).toBeVisible();
  await page.getByLabel("Nom de la formule").fill("Full Page Plan");
  await clickMenuLink("Membres");
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole("button", { name: "Abandonner" }).click();
  await expect(page).toHaveURL(membersPath);
});

test("Register & collect never blocks logout, session changes or browser Back", async ({ page, acceptance }) => {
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
  await page.getByLabel("Nom complet").fill("BackTest");
  await page.goBack();
  await expect(page).toHaveURL(membersPath);
  await expect(page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" })).toHaveCount(0);

  await page.goto(registerPath);
  await page.getByLabel("Nom complet").fill("LogoutTest");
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
  await expect(page.getByRole("link", { name: "Commencer l’essai gratuit de 14 jours" }).first()).toBeVisible();
  expect(unexpectedUnload, "logout never triggers beforeunload").toBe(0);
  page.off("dialog", onUnexpected);

  await signIn(page, owner);
  await page.goto(registerPath);
  await page.getByLabel("Nom complet").fill("OtherTabSession");
  page.on("dialog", onUnexpected);
  const secondPage = await page.context().newPage();
  await secondPage.goto("/logout");
  await signIn(secondPage, JOURNEY_FIXTURES.manager);
  await secondPage.close();
  await expect(page.getByLabel("Nom complet")).toHaveCount(0, { timeout: 20_000 });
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
  await expect(page.locator("#register-site")).toHaveValue(site);
  await page.getByLabel("Formule", { exact: true }).selectOption(plan);
  await page.getByLabel("Nom complet", { exact: true }).fill("Uncertain Link");
  const postsBefore = traffic.registrationPosts;
  await choosePayment(page, "Encaisser");
  traffic.failNextRegistration = true;
  await page.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
  const retryButton = page.getByRole("button", { name: "Réessayer le même encaissement" });
  await expect(retryButton).toBeVisible();
  const checkList = page.getByRole("link", { name: "Vérifier la liste des membres" });
  await expect(checkList).toBeVisible();

  await checkList.click();
  const discardDialog = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" });
  await expect(discardDialog).toBeVisible();
  await expect(discardDialog).toContainText("Ce que vous avez saisi sera perdu.");
  await discardDialog.getByRole("button", { name: "Continuer la saisie" }).click();
  await expect(discardDialog).toHaveCount(0);
  await expect(page).toHaveURL(registerPath);
  await expect(retryButton).toBeVisible();
  await expect(registrationKey).toHaveValue(keyBeforeUnknown);
  await expect(page.getByLabel("Nom complet", { exact: true })).toHaveValue("Uncertain Link");

  await retryButton.click();
  await expect(page.getByRole("dialog", { name: "Membre inscrit" })).toBeVisible();
  expect(traffic.registrationPosts - postsBefore).toBe(2);
  expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(1);
});

test("the owner corrects a cancelled payment, then gives back the money of the new one", async ({ page, request, acceptance }) => {
  const { owner } = JOURNEY_FIXTURES;
  const { harness, auth } = acceptance;
  const org = randomUUID(), site = randomUUID(), member = randomUUID(), plan = randomUUID(), membership = randomUUID(), period = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Correction test','correction-${org}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name) VALUES ('${org}','${owner.userId}','owner','Salma Bennis');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Correction site','Africa/Casablanca');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES ('${member}','${org}','${site}','Correction','Member');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,300);
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${org}','${site}','${member}','${plan}','2020-01-01','2020-01-31');
    INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES ('${period}','${org}','${site}','${member}','${membership}','2020-01-01','2020-02-01','2020-01-01',30000);`);
  const headers = { authorization: "Bearer " + auth.tokenFor(owner), "x-organization-id": org, "idempotency-key": randomUUID() };
  const sale = await request.post(LOCAL_API_URL + "/payments", { headers, data: { periodId: period, amountMinor: "30000" } });
  expect(sale.status()).toBe(201);
  const first = String((await sale.json()).id);
  const movements = () => harness.queryRows(`SELECT kind, amount_minor::text AS amount FROM app.cash_movements
    WHERE organization_id='${org}' ORDER BY occurred_at, kind`);
  const dialog = page.getByRole("dialog");

  await signIn(page, owner);
  await page.goto(`/dashboard/payments?organization=${org}`);
  await page.getByRole("button", { name: "Corriger", exact: true }).click();
  await expect(dialog.getByText("L’abonnement redevient non payé : 300,00 MAD à encaisser.")).toBeVisible();
  await dialog.getByLabel("Motif de l’annulation").fill("Mauvais paiement");
  await dialog.getByRole("button", { name: "Confirmer l’annulation" }).click();
  await dialog.getByRole("button", { name: "Corriger et encaisser" }).click();
  await expect(dialog.getByText("Aucun argent à encaisser ni à rendre.")).toBeVisible();
  await dialog.getByRole("button", { name: "Enregistrer la correction" }).click();
  await expect(dialog.getByText("Paiement corrigé enregistré.")).toBeVisible();
  const second = String(harness.queryRows(`SELECT payment_id FROM app.payment_replacements WHERE replaces_payment_id='${first}'`)[0]?.payment_id);
  await expect(dialog.getByText(`Remplacé par le reçu ${second}`)).toBeVisible();
  await dialog.getByRole("button", { name: "Fermer" }).click();
  await expect(dialog).toHaveCount(0);
  expect(movements(), "the kept money moves once").toEqual([{ kind: "received", amount: "30000" }]);

  const active = page.getByRole("row").filter({ hasText: `Remplace le reçu ${first.slice(0, 8)}` });
  await expect(page.getByRole("row").filter({ hasText: `Remplacé par le reçu ${second.slice(0, 8)}` })).toHaveCount(1);
  await active.getByRole("button", { name: "Corriger", exact: true }).click();
  await dialog.getByLabel("Motif de l’annulation").fill("Le membre est parti");
  await dialog.getByRole("button", { name: "Confirmer l’annulation" }).click();
  await dialog.getByRole("button", { name: "Argent rendu par moi" }).click();
  await expect(dialog.getByLabel("Rendu par").locator("option:checked")).toHaveText("Salma Bennis (vous)");
  await dialog.getByRole("button", { name: "Confirmer l’argent rendu" }).click();
  await expect(dialog.getByText("Argent rendu enregistré.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Argent rendu par moi" }), "a second return is not offered").toHaveCount(0);
  await dialog.getByRole("button", { name: "Fermer" }).click();
  await expect(page.getByText("À rendre", { exact: false })).toHaveCount(0);
  expect(movements()).toEqual([{ kind: "received", amount: "30000" }, { kind: "returned", amount: "-30000" }]);
});

test("Historique shows the owner an edited phone and a reversed payment, and refuses the manager", async ({ page, acceptance }) => {
  const { owner, manager } = JOURNEY_FIXTURES;
  const { harness } = acceptance;
  const org = randomUUID(), site = randomUUID(), member = randomUUID(), plan = randomUUID();
  const membership = randomUUID(), period = randomUUID(), managerMembership = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','History test','history-${org}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name) VALUES ('${org}','${owner.userId}','owner','Karim Alaoui');
    INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role) VALUES ('${managerMembership}','${org}','${manager.userId}','manager');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','History site','Africa/Casablanca');
    INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES ('${org}','${managerMembership}','${site}');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone) VALUES ('${member}','${org}','${site}','History','Member','+212600000783');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,100);
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${org}','${site}','${member}','${plan}','2020-01-01','2020-01-31');
    INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES ('${period}','${org}','${site}','${member}','${membership}','2020-01-01','2020-02-01','2020-01-01',10000);`);
  const code = String(harness.queryRows(`SELECT member_code::text AS code FROM app.customers WHERE id = '${member}'`)[0]?.code);
  const historyPath = `/dashboard/history?organization=${org}`;
  const phoneLine = page.getByRole("row", { name: `Karim Alaoui a modifié la fiche du membre ${code}` });
  const reversalLine = page.getByRole("row", { name: new RegExp(`^Karim Alaoui a inversé un paiement de 100,00\\sMAD du membre ${code}`) });
  const unpaidLine = page.getByRole("row", { name: /^Karim Alaoui a remis un abonnement en non payé : Mensuel, 100,00\sMAD, du 01\/01\/2020 au 31\/01\/2020/ });

  await signIn(page, owner);
  await test.step("the owner changes the phone", async () => {
    await page.goto(`/dashboard/members/${member}?organization=${org}`);
    await page.getByRole("link", { name: "Modifier le membre" }).click();
    const edit = page.getByRole("dialog", { name: "Modifier le membre" });
    await edit.getByLabel("Téléphone", { exact: true }).fill("+212600000784");
    await edit.getByRole("button", { name: "Enregistrer le membre" }).click();
    await expect(edit).toHaveCount(0);
    expect(harness.queryRows(`SELECT phone FROM app.customers WHERE id = '${member}'`)).toEqual([{ phone: "+212600000784" }]);
  });

  await test.step("the owner collects then reverses a payment", async () => {
    await page.goto(`/dashboard/deadlines?organization=${org}&view=overdue`);
    await page.getByRole("row").filter({ hasText: "History Member" }).getByRole("button", { name: "Encaisser", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Confirmer les 100,00 MAD" }).click();
    await expect(dialog.getByText("Paiement enregistré.")).toBeVisible();
    await dialog.getByRole("button", { name: "Fermer" }).click();
    await page.goto(`/dashboard/payments?organization=${org}`);
    await page.getByRole("row").filter({ hasText: "100,00 MAD" }).getByRole("button", { name: "Corriger", exact: true }).click();
    await dialog.getByLabel("Motif de l’annulation").fill("Montant saisi deux fois");
    await dialog.getByRole("button", { name: "Confirmer l’annulation" }).click();
    await expect(dialog.getByText("Paiement annulé. Le reçu d’origine est conservé et marqué comme inversé.")).toBeVisible();
  });

  await test.step("the three lines are complete and filters narrow them", async () => {
    await page.goto(historyPath);
    await expect(page.getByRole("heading", { level: 1, name: "Historique", exact: true })).toBeVisible();
    await expect(page.locator("tbody").getByRole("row")).toHaveCount(3);
    await expect(phoneLine).toContainText("+212600000783");
    await expect(phoneLine).toContainText("+212600000784");
    await expect(phoneLine).toContainText("History site");
    await expect(reversalLine).toContainText("Montant saisi deux fois");
    await expect(unpaidLine).toHaveCount(1);
    await expectPhoneCard(page, phoneLine, ["Voir le membre"]);

    await page.getByRole("combobox", { name: "Type d’action", exact: true }).selectOption({ label: "Paiements" });
    await page.getByLabel("Membre", { exact: true }).fill(code);
    await page.getByRole("button", { name: "Appliquer les filtres" }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("category") === "payment" && url.searchParams.get("member") === code);
    await expect(phoneLine).toHaveCount(0);
    await expect(unpaidLine).toHaveCount(0);
    await expect(reversalLine).toBeVisible();

    await page.getByLabel("Membre", { exact: true }).fill("History");
    await page.getByRole("button", { name: "Appliquer les filtres" }).click();
    await expect(page.getByText("Saisissez le code du membre, par exemple 124, ou son ancien numéro, par exemple GT-000255.")).toBeVisible();
  });

  await test.step("the manager is refused", async () => {
    await signOut(page);
    await expect(page).toHaveURL(/\/$/);
    await signIn(page, manager);
    await page.goto(historyPath);
    await expect(page.getByText("Votre rôle ne donne pas accès à la page Historique.")).toBeVisible();
    await expect(page.getByRole("row")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Historique", exact: true })).toHaveCount(0);
  });
});

test("a possible duplicate is compared before saving and one member is created after a double click or a lost answer", async ({ page, acceptance }, testInfo) => {
  const { harness } = acceptance;
  const { owner } = JOURNEY_FIXTURES;
  const org = randomUUID(), site = randomUUID(), father = randomUUID(), plan = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Duplicate test','duplicate-${org}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name) VALUES ('${org}','${owner.userId}','owner','Salma Bennis');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Duplicate site','Africa/Casablanca');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone) VALUES ('${father}','${org}','${site}','Karim','Alaoui','+212600000789');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,300);`);
  const membersPath = `/dashboard/members?organization=${org}`;
  const registerPath = `/dashboard/members/register?organization=${org}`;
  const codeOf = (fullName: string) => String(harness.queryRows(
    `SELECT member_code::text AS code FROM app.customers WHERE organization_id='${org}' AND full_name='${fullName}'`)[0]?.code);
  const membersNamed = (fullName: string) => harness.queryRows(
    `SELECT id FROM app.customers WHERE organization_id='${org}' AND full_name='${fullName}'`);
  const fatherCode = String(harness.queryRows(
    `SELECT member_code::text AS code FROM app.customers WHERE id='${father}'`)[0]?.code);
  const panel = page.getByRole("region", { name: "Ce membre existe peut-être déjà" });
  const title = panel.getByRole("heading", { name: "Ce membre existe peut-être déjà" });
  const createAnyway = panel.getByRole("button", { name: "Créer quand même" });
  const dialog = page.getByRole("dialog", { name: "Ajouter un membre" });
  const submit = dialog.getByRole("button", { name: "Ajouter le membre", exact: true });

  await signIn(page, owner);

  await test.step("the match appears on a phone before anything is saved", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(membersPath);
    await page.getByRole("button", { name: "Ajouter un membre", exact: true }).click();
    await dialog.getByLabel("Site", { exact: true }).selectOption(site);
    await dialog.getByLabel("Nom complet", { exact: true }).fill("Yanis Alaoui");
    await dialog.getByLabel("Téléphone", { exact: true }).fill("06 00 00 07 89");
    await submit.dblclick();
    await expect(title).toBeFocused();
    await expect(panel).toContainText("Karim Alaoui");
    await expect(panel).toContainText(fatherCode);
    await expect(panel).toContainText("Duplicate site");
    await expect(panel).toContainText("Même téléphone");
    await expect(panel).toContainText("Aucun abonnement");
    await expect(panel).not.toContainText("Nom très proche");
    expect(membersNamed("Yanis Alaoui"), "nothing is created before the choice").toHaveLength(0);
    await expect.poll(() => dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    for (const control of await panel.locator("a, button").all()) {
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    }
    await captureProofScreenshot(page, testInfo, "possible-duplicate-phone", { fullPage: false });
  });

  await test.step("opening the profile asks first and an edit removes the warning", async () => {
    await page.keyboard.press("Tab");
    await expect(panel.getByRole("link", { name: `Ouvrir le profil : Karim Alaoui, ${fatherCode}` })).toBeFocused();
    await page.keyboard.press("Enter");
    const question = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" });
    await question.getByRole("button", { name: "Continuer la saisie" }).click();
    await expect(dialog.getByLabel("Nom complet", { exact: true })).toHaveValue("Yanis Alaoui");
    await panel.getByRole("button", { name: "Modifier les informations" }).click();
    await expect(panel).toHaveCount(0);
    await expect(dialog.getByLabel("Nom complet", { exact: true })).toBeFocused();
    await submit.click();
    await expect(title).toBeFocused();
    await dialog.getByLabel("Téléphone", { exact: true }).fill("06 00 00 07 8");
    await expect(panel).toHaveCount(0);
    await dialog.getByLabel("Téléphone", { exact: true }).fill("06 00 00 07 89");
    await submit.click();
    await expect(title).toBeFocused();
  });

  await test.step("a double click on Créer quand même creates one member", async () => {
    await createAnyway.dblclick();
    await expect(page.getByRole("dialog", { name: "Membre ajouté" })).toBeVisible();
    expect(membersNamed("Yanis Alaoui")).toHaveLength(1);
    expect(harness.queryRows(`SELECT first_name, phone FROM app.customers WHERE id='${father}'`)).toEqual([{ first_name: "Karim", phone: "+212600000789" }]);
  });

  await test.step("a retry after a lost answer finds the member already created", async () => {
    await page.getByRole("button", { name: "Ajouter un autre membre" }).click();
    await dialog.getByLabel("Nom complet", { exact: true }).fill("Nadia Tazi");
    let lost = 0;
    const routePattern = "**/dashboard/members?*";
    await page.route(routePattern, async route => {
      if (lost === 0 && route.request().method() === "POST" && route.request().headers()["next-action"]) {
        lost += 1;
        await route.fetch();
        await route.abort("connectionreset");
        return;
      }
      await route.continue();
    });
    try {
      await submit.click();
      await expect(dialog.getByText("Nous n’avons pas pu confirmer la création du membre.", { exact: false })).toBeFocused();
      expect(membersNamed("Nadia Tazi"), "the lost answer had already saved the member").toHaveLength(1);
      await dialog.getByRole("button", { name: "Réessayer", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Membre ajouté" })).toBeVisible();
      expect(membersNamed("Nadia Tazi")).toHaveLength(1);
    } finally {
      await page.unrouteAll({ behavior: "wait" });
    }
  });

  await test.step("a registration with payment warns first, then saves and collects once", async () => {
    await page.goto(registerPath);
    await page.getByLabel("Formule", { exact: true }).selectOption(plan);
    await page.getByLabel("Nom complet", { exact: true }).fill("Lina Alaoui");
    await page.getByLabel("Téléphone", { exact: true }).fill("0600000789");
    await choosePayment(page, "Encaisser");
    await page.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
    await expect(title).toBeFocused();
    await expect(page.getByText(/Une inscription précédente n’est pas encore confirmée/)).toHaveCount(0);
    expect(membersNamed("Lina Alaoui")).toHaveLength(0);
    expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${org}'`)).toHaveLength(0);
    await createAnyway.dblclick();
    await expect(page.getByRole("dialog", { name: "Membre inscrit" })).toBeVisible();
    expect(membersNamed("Lina Alaoui")).toHaveLength(1);
    expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${org}'`)).toHaveLength(1);
  });

  await test.step("Historique has one line for each confirmed duplicate", async () => {
    await page.goto(`/dashboard/history?organization=${org}`);
    await expect(page.locator("tbody").getByRole("row")).toHaveCount(2);
    await expect(page.getByRole("row", { name: `Salma Bennis a créé le membre ${codeOf("Yanis Alaoui")} malgré un profil semblable (${fatherCode})` })).toBeVisible();
    await expect(page.getByRole("row", { name: `Salma Bennis a créé le membre ${codeOf("Lina Alaoui")} malgré des profils semblables (${fatherCode}, ${codeOf("Yanis Alaoui")})` })).toBeVisible();
  });

  await test.step("the warning comes before the cash code, which is never kept", async () => {
    harness.adminSql(`INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required, updated_by_auth_user_id)
      VALUES ('${org}', true, '${owner.userId}');`);
    await page.goto(registerPath);
    await page.getByLabel("Formule", { exact: true }).selectOption(plan);
    await page.getByLabel("Nom complet", { exact: true }).fill("Karim Alaoui");
    await choosePayment(page, "Encaisser");
    const code = page.getByLabel("Code de caisse (4 chiffres)");
    await code.fill("0000");
    await page.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
    await expect(title).toBeFocused();
    await expect(panel).toContainText("Nom très proche");
    await expect(code).toHaveValue("");
    await createAnyway.click();
    await expect(code, "the code is asked again before anything is sent").toBeFocused();
    expect(membersNamed("Karim Alaoui")).toHaveLength(1);
  });
});

test("a moved member keeps old payments at the first site and pays at the new one", async ({ page, acceptance }, testInfo) => {
  const { owner } = JOURNEY_FIXTURES;
  const { harness } = acceptance;
  const org = randomUUID(), casa = randomUUID(), rabat = randomUUID(), member = randomUUID(), plan = randomUUID();
  const membership = randomUUID(), paid = randomUUID(), unpaid = randomUUID(), payment = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Move test','move-${org}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name) VALUES ('${org}','${owner.userId}','owner','Karim Alaoui');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES
      ('${casa}','${org}','Move Casa','Africa/Casablanca'), ('${rabat}','${org}','Move Rabat','Africa/Casablanca');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES ('${member}','${org}','${casa}','Salma','Moved');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,200);
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${org}','${casa}','${member}','${plan}','2020-01-01','2020-02-29');
    INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor) VALUES
      ('${paid}','${org}','${casa}','${member}','${membership}','2020-01-01','2020-02-01','2020-01-01',20000),
      ('${unpaid}','${org}','${casa}','${member}','${membership}','2020-02-01','2020-03-01','2020-02-01',20000);
    INSERT INTO app.payments(id,organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
      VALUES ('${payment}','${org}','${paid}',20000,now(),'${owner.userId}','${casa}');
    INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id) VALUES ('${org}','${paid}','${payment}');`);
  const code = String(harness.queryRows(`SELECT member_code::text AS code FROM app.customers WHERE id = '${member}'`)[0]?.code);
  const expectCash = async (site: string, payments: number) => {
    await page.goto(`/dashboard/payments?organization=${org}&siteId=${site}`);
    await expect(page.getByRole("heading", { level: 1, name: "Caisse", exact: true })).toBeVisible();
    if (payments === 0) await expect(page.getByText("Aucun encaissement ne correspond aux filtres sélectionnés.")).toBeVisible();
    await expect(page.locator("tbody").getByRole("row").filter({ hasText: "200,00 MAD" })).toHaveCount(payments);
  };

  await signIn(page, owner);
  await expectCash(casa, 1);
  await expectCash(rabat, 0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/dashboard/members?organization=${org}`);
  await page.getByRole("link", { name: "Voir le membre", exact: true }).click();
  const profile = page.getByRole("dialog", { name: "Fiche du membre", exact: true });
  const trigger = profile.getByRole("button", { name: "Changer de site", exact: true });
  await trigger.click();
  const popup = page.getByRole("dialog", { name: "Changer de site", exact: true });
  await expect(popup.getByText("L’équipe de Move Casa ne verra plus ce profil, même si le membre s’y entraîne encore.")).toBeVisible();
  await popup.getByLabel("Motif (facultatif)", { exact: true }).fill("Changement de quartier");
  await captureProofScreenshot(page, testInfo, "member-site-move");
  await popup.getByRole("button", { name: "Changer de site", exact: true }).dblclick();
  await expect(popup).toHaveCount(0);
  await expect(profile.getByText("Salma Moved est maintenant à Move Rabat.", { exact: true })).toBeVisible();
  await expect(trigger).toBeFocused();
  expect(harness.queryRows(`SELECT from_site_id::text, to_site_id::text FROM app.member_site_moves WHERE customer_id = '${member}'`))
    .toEqual([{ from_site_id: casa, to_site_id: rabat }]);

  await expectCash(casa, 1);
  await expectCash(rabat, 0);

  await page.goto(`/dashboard/members/${member}?organization=${org}`);
  await page.getByRole("button", { name: "Voir le reçu", exact: true }).click();
  await expect(page.getByRole("dialog"), "the old receipt keeps its site").toContainText("Move Casa");
  await page.getByRole("dialog").getByRole("button", { name: "Fermer", exact: true }).click();
  await page.getByRole("region", { name: "Abonnement et paiement", exact: true }).getByRole("button", { name: "Encaisser", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirmer les 200,00 MAD" }).click();
  await expect(page.getByRole("dialog").getByText("Paiement enregistré.")).toBeVisible();

  await expectCash(casa, 1);
  await expectCash(rabat, 1);

  await page.goto(`/dashboard/history?organization=${org}`);
  const line = page.getByRole("row", { name: `Karim Alaoui a déplacé le membre ${code} de Move Casa à Move Rabat` });
  await expect(line).toContainText("Changement de quartier");
});

test("a membership recorded as not paid is collected later, and one recorded by mistake is cancelled", async ({ page, acceptance }, testInfo) => {
  const { harness } = acceptance;
  const { owner } = JOURNEY_FIXTURES;
  const org = randomUUID(), site = randomUUID(), other = randomUUID(), plan = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Unpaid test','unpaid-${org}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name) VALUES ('${org}','${owner.userId}','owner','Salma Bennis');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Unpaid site','Africa/Casablanca');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES ('${other}','${org}','${site}','Yanis','Tazi');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Mensuel',1,200);`);
  const membersPath = `/dashboard/members?organization=${org}`;
  const payments = () => harness.queryRows(`SELECT amount_minor::text AS amount FROM app.payments WHERE organization_id='${org}'`);
  const rowOf = (name: string) => page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
  await signIn(page, owner);

  await test.step("a registration as not paid creates no payment and says so", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/dashboard/members/register?organization=${org}`);
    await page.getByLabel("Formule", { exact: true }).selectOption(plan);
    await page.getByLabel("Nom complet", { exact: true }).fill("Lina Alaoui");
    await expect(page.getByRole("button", { name: "Choisir le paiement", exact: true })).toBeDisabled();
    await choosePayment(page, "Non payé");
    await page.getByRole("button", { name: "Enregistrer non payé · 200,00 MAD", exact: true }).dblclick();
    await expect(page.getByRole("heading", { name: "Membre inscrit", exact: true })).toBeFocused();
    await expect(page.getByText("Non payé · 200,00 MAD", { exact: true })).toBeVisible();
    await captureProofScreenshot(page, testInfo, "registration-not-paid");
    expect(payments()).toEqual([]);
    expect(harness.queryRows(`SELECT origin FROM app.membership_periods WHERE organization_id='${org}'`)).toEqual([{ origin: "unpaid" }]);
  });

  await test.step("the Members row collects the amount later", async () => {
    await page.goto(membersPath);
    const row = rowOf("Lina Alaoui");
    await expect(row).toContainText("Non payé · 200,00 MAD");
    await expect(rowOf("Yanis Tazi")).toContainText("Sans abonnement");
    await row.getByRole("button", { name: "Encaisser", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirmer les 200,00 MAD", exact: true }).click();
    await expect(page.getByRole("dialog").getByText("Paiement enregistré.")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Fermer", exact: true }).click();
    await expect(row).toContainText("Payé");
    await expect(row).not.toContainText("Non payé");
    expect(payments()).toEqual([{ amount: "20000" }]);
  });

  await test.step("the owner cancels a membership recorded by mistake", async () => {
    await page.goto(`/dashboard/memberships/new?organization=${org}&memberId=${other}`);
    await page.getByLabel("Formule", { exact: true }).selectOption(plan);
    await page.getByLabel("Date de début", { exact: true }).fill(siteToday());
    await choosePayment(page, "Non payé");
    await page.getByRole("button", { name: "Enregistrer non payé · 200,00 MAD", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/, { timeout: 30_000 });
    await page.goto(`/dashboard/members/${other}?organization=${org}`);
    const summary = page.getByRole("region", { name: "Abonnement et paiement", exact: true });
    await expect(summary).toContainText("Non payé · 200,00 MAD");
    await summary.getByRole("button", { name: "Annuler cet abonnement non payé", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").fill("Mauvais membre");
    await dialog.getByRole("button", { name: "Confirmer l’annulation", exact: true }).click();
    await expect(dialog.getByText("Abonnement non payé annulé.")).toBeVisible();
    await dialog.getByRole("button", { name: "Fermer", exact: true }).click();
    await expect(summary).toContainText("Sans abonnement");
    expect(harness.queryRows(`SELECT m.status, p.status AS period_status, p.cancel_reason FROM app.memberships m
      JOIN app.membership_periods p ON p.membership_id = m.id WHERE m.customer_id='${other}'`))
      .toEqual([{ status: "cancelled", period_status: "cancelled", cancel_reason: "Mauvais membre" }]);
    expect(payments()).toHaveLength(1);
  });

  await test.step("the header search collects over the filtered Caisse without leaving it", async () => {
    await page.goto(`/dashboard/members/register?organization=${org}`);
    await page.getByLabel("Formule", { exact: true }).selectOption(plan);
    await page.getByLabel("Nom complet", { exact: true }).fill("Salim Idrissi");
    await choosePayment(page, "Non payé");
    await page.getByRole("button", { name: "Enregistrer non payé · 200,00 MAD", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Membre inscrit", exact: true })).toBeFocused();
    const filteredCash = `/dashboard/payments?organization=${org}&siteId=${site}`;
    await page.goto(filteredCash);
    const found = (await searchMember(page, "Salim Idrissi")).getByRole("listitem").filter({ hasText: "Salim Idrissi" });
    await expect(found).toContainText("Non payé · 200,00 MAD");
    await found.getByRole("button", { name: "Encaisser", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirmer les 200,00 MAD", exact: true }).click();
    await expect(page.getByRole("dialog").getByText("Paiement enregistré.")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Fermer", exact: true }).click();
    await expect(found).toContainText("Payé");
    await expect(found).not.toContainText("Non payé");
    const url = new URL(page.url());
    expect(url.pathname + url.search).toBe(filteredCash);
    expect(payments()).toHaveLength(2);
  });
});

test("required insurance is quoted before payment, supports a separate receipt and exposes manual reminders", async ({ page, acceptance }, testInfo) => {
  const { harness } = acceptance;
  const owner = JOURNEY_FIXTURES.owner;
  const organization = randomUUID();
  const site = randomUUID();
  const plan = randomUUID();
  const standaloneMember = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${organization}','Insurance test','insurance-${organization}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES ('${organization}','${owner.userId}','owner');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${organization}','Insurance site','Africa/Casablanca');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${organization}','Monthly',1,300);
    INSERT INTO app.organization_insurance_settings(organization_id,enabled,kind,price_minor,required)
      VALUES ('${organization}',true,'yearly',10000,true);
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone)
      VALUES ('${standaloneMember}','${organization}','${site}','Insurance','Standalone','+212600000099');
  `);
  await signIn(page, owner);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/dashboard/members/register?organization=${organization}`);
  await page.getByLabel("Formule", { exact: true }).selectOption(plan);
  await page.getByLabel("Nom complet", { exact: true }).fill("Insurance Registered");
  await choosePayment(page, "Encaisser");
  await page.getByRole("button", { name: "Encaisser · 300,00 MAD", exact: true }).click();
  const insurance = page.getByRole("group", { name: "Assurance" });
  await expect(insurance).toContainText("Assurance obligatoire");
  await expect(insurance).toContainText("Assurance · 100,00 MAD");
  await expect(page.getByText("À encaisser maintenant : 400,00 MAD", { exact: true })).toBeVisible();
  expect(harness.queryRows(`SELECT id FROM app.payments WHERE organization_id='${organization}'`)).toHaveLength(0);
  await captureProofScreenshot(page, testInfo, "required-insurance-quote");
  const confirm = page.getByRole("button", { name: "Encaisser · 400,00 MAD", exact: true });
  await confirm.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("400,00 MAD", { exact: true }).last()).toBeVisible();
  await expect.poll(() => harness.queryRows(`SELECT kind FROM app.payment_lines WHERE organization_id='${organization}' ORDER BY position`))
    .toEqual([{ kind: "membership" }, { kind: "insurance" }]);

  await page.goto(`/dashboard/members?organization=${organization}&insurance=due`);
  const standalone = page.getByRole("listitem").filter({ hasText: "Insurance Standalone" });
  await expect(standalone).toBeVisible();
  await standalone.getByText("Rappel d’assurance WhatsApp").click();
  await standalone.getByLabel("Langue").selectOption("darija");
  await expect(standalone.getByText(/Salam Insurance Standalone/)).toBeVisible();
  const openInsurance = standalone.getByRole("button", { name: "Ouvrir WhatsApp" });
  await expect(openInsurance).toBeEnabled();
  harness.adminSql(`UPDATE app.customers SET phone='+212600000098'
    WHERE organization_id='${organization}' AND id='${standaloneMember}'`);
  await openInsurance.click();
  await expect(standalone.getByText(/La fiche a changé/)).toBeVisible();
  await expect(standalone).toContainText("+212600000098");
  await expect(openInsurance).toBeEnabled();
  await standalone.getByLabel("Langue").selectOption("en");
  await expect(standalone.getByText(/your insurance has not been recorded yet/)).toBeVisible();
  await page.goto(`/dashboard/members/${standaloneMember}?organization=${organization}`);
  await page.getByRole("button", { name: "Encaisser l’assurance", exact: true }).click();
  await page.getByRole("button", { name: "Confirmer 100,00 MAD", exact: true }).click();
  await expect(page.getByText("Reçu d’assurance · 100,00 MAD", { exact: true })).toBeVisible();
  await captureProofScreenshot(page, testInfo, "standalone-insurance-receipt");
  await expect.poll(() => harness.queryRows(`SELECT id FROM app.memberships WHERE organization_id='${organization}' AND customer_id='${standaloneMember}'`)).toHaveLength(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("required and repeatable fees share one cash payment on a phone", async ({ page, acceptance }, testInfo) => {
  const { harness } = acceptance;
  const owner = JOURNEY_FIXTURES.owner;
  const organization = randomUUID(), site = randomUUID(), plan = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${organization}','Fee test','fee-${organization}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES ('${organization}','${owner.userId}','owner');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${organization}','Fee site','Africa/Casablanca');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${organization}','Mensuel',1,200);
    INSERT INTO app.organization_fees(organization_id,name,price_minor,required,repeatable,active)
      VALUES ('${organization}','Inscription',5000,true,false,true),('${organization}','Casier',3000,false,true,true);
  `);
  await signIn(page, owner);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/dashboard/members/register?organization=${organization}`);
  await page.getByLabel("Formule", { exact: true }).selectOption(plan);
  await page.getByLabel("Nom complet", { exact: true }).fill("Membre Frais");
  await choosePayment(page, "Encaisser");
  await page.getByRole("button", { name: "Encaisser · 200,00 MAD", exact: true }).click();
  const fees = page.getByRole("group", { name: "Frais", exact: true });
  await expect(fees.getByRole("checkbox", { name: /Inscription/ })).toBeChecked();
  await fees.getByRole("checkbox", { name: /Casier/ }).check();
  await fees.getByLabel("Quantité · Casier").fill("2");
  await expect(fees).toContainText("110,00 MAD");
  await captureProofScreenshot(page, testInfo, "fee-checkout-phone");
  await page.getByRole("button", { name: "Encaisser · 310,00 MAD", exact: true }).press("Enter");
  await expect.poll(() => harness.queryRows(`SELECT amount_minor::text AS total FROM app.payments WHERE organization_id='${organization}'`)).toEqual([{ total: "31000" }]);
  await expect(page.getByRole("region", { name: /Reçu d.encaissement/ }).getByText("100", { exact: true })).toBeVisible();
  await captureProofScreenshot(page, testInfo, "numbered-fee-receipt");
  await page.goto(`/dashboard/receipts?organization=${organization}&q=100`);
  await expect(page.getByRole("heading", { name: "Reçu par numéro" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Membres correspondants" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Reçu d’encaissement n° 100" })).toBeVisible();
  await expect(page.getByText(/Casier ×2/)).toBeVisible();
  await page.getByRole("button", { name: "Copier / WhatsApp" }).press("Enter");
  await expect(page.getByRole("textbox", { name: "Texte du reçu" })).toHaveValue(/310,00/);
  await captureProofScreenshot(page, testInfo, "detailed-fee-receipt-phone");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Reçu d’encaissement n° 100" })).toBeVisible();

  await expect.poll(() => harness.queryRows(`SELECT quantity::int AS quantity, amount_minor::text AS amount FROM app.member_fee_payments WHERE organization_id='${organization}' ORDER BY quantity`))
    .toEqual([{ quantity: 1, amount: "5000" }, { quantity: 2, amount: "6000" }]);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("cash session keeps the count blind on mobile and freezes the counted amount", async ({ page, request, acceptance }, testInfo) => {
  const { owner } = JOURNEY_FIXTURES;
  const { harness, auth } = acceptance;
  const org=randomUUID(),site=randomUUID(),plan=randomUUID(),entries=Array.from({length:4},()=>({member:randomUUID(),membership:randomUUID(),period:randomUUID()}));
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Cash session test','session-${org}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role,display_name) VALUES ('${org}','${owner.userId}','owner','Cash Owner');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Cash site','Africa/Casablanca');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Monthly',1,800);
    ${entries.map(({member,membership,period})=>`
      INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES ('${member}','${org}','${site}','Session','Member');
      INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
        VALUES ('${membership}','${org}','${site}','${member}','${plan}','2026-12-01','2026-12-31');
      INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
        VALUES ('${period}','${org}','${site}','${member}','${membership}','2026-12-01','2027-01-01','2026-12-01',80000);`).join("\n")}`);
  const headers={authorization:"Bearer "+auth.tokenFor(owner),"x-organization-id":org,"idempotency-key":randomUUID()};
  await page.setViewportSize({width:390,height:844});
  await signIn(page,owner);
  await page.goto(`/dashboard/cash-sessions?organization=${org}&site=${site}`);
  await page.getByLabel("Fond initial (MAD)").fill("100");
  await page.getByRole("button",{name:"Enregistrer le fond initial"}).click();
  await expect(page.getByRole("status").filter({hasText:"Fond initial enregistré."})).toBeVisible();
  const collect=async(period:string)=>{const paid=await request.post(LOCAL_API_URL+"/payments",{headers:{...headers,"idempotency-key":randomUUID()},data:{periodId:period,amountMinor:"80000"}});expect(paid.status()).toBe(201);};
  for(const entry of entries.slice(0,3))await collect(entry.period);
  harness.adminSql(`UPDATE app.cash_sessions SET opened_at=now()-interval '2 days' WHERE organization_id='${org}' AND counted_at IS NULL`);
  await page.reload();
  await expect(page.getByText(/Caisse restée ouverte/)).toBeVisible();
  await expect(page.getByText(/Le prochain encaissement sera enregistré/)).toBeVisible();
  await captureProofScreenshot(page,testInfo,"cash-late-warning-phone");
  await expect(page.getByRole("listitem").filter({hasText:"Encaissement ·"})).toHaveCount(0);
  await expect(page.getByText("Attendu",{exact:true})).toHaveCount(0);
  await expect(page.getByLabel("Montant compté (MAD)")).toHaveAttribute("inputmode","decimal");
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByLabel("Montant compté (MAD)").fill("2400");
  await captureProofScreenshot(page,testInfo,"cash-session-blind");
  await page.getByRole("button",{name:"Valider mon comptage"}).press("Enter");
  await expect(page.getByText("Attendu",{exact:true})).toBeVisible();
  await expect(page.getByLabel("Motif de l’écart")).toBeVisible();
  await expect(page.getByText("−100,00 MAD",{exact:true})).toBeVisible();
  await captureProofScreenshot(page,testInfo,"cash-session-difference");
  await page.getByLabel("Motif de l’écart").fill("Écart constaté");
  await page.getByRole("button",{name:"Clôturer avec le motif"}).click();
  await expect(page.getByText("Écart constaté",{exact:true})).toBeVisible();
  expect(harness.queryRows(`SELECT counted_minor::text,expected_minor::text,note FROM app.cash_sessions WHERE organization_id='${org}'`)).toEqual([{counted_minor:"240000",expected_minor:"250000",note:"Écart constaté"}]);
  await expect(page.getByRole("heading",{name:"Ajouter de l’argent"})).toHaveCount(0);
  await captureProofScreenshot(page,testInfo,"cash-session-count");
  await collect(entries[3]!.period);
  await page.reload();
  await expect(page.getByLabel("Montant compté (MAD)")).toBeVisible();
  expect(harness.queryRows(`SELECT count(*)::int AS n FROM app.cash_sessions WHERE organization_id='${org}'`)).toEqual([{n:2}]);
  expect(harness.queryRows(`SELECT count(*)::int AS n FROM app.cash_session_movements WHERE organization_id='${org}'`)).toEqual([{n:4}]);
  await page.getByRole("link",{name:"Historique des remises"}).press("Enter");
  await expect(page.getByRole("heading",{name:"Remises de caisse"})).toBeVisible();
  await page.getByRole("button",{name:"Argent reçu",exact:true}).press("Enter");
  await expect(page.getByRole("button",{name:"Rouvrir",exact:true})).toBeVisible();
  await page.getByLabel("Motif de réouverture").fill("Nouveau contrôle");
  await page.getByRole("button",{name:"Rouvrir",exact:true}).click();
  await page.getByLabel("Nouveau montant compté (MAD)").fill("2490");
  await page.getByRole("button",{name:"Valider le nouveau comptage"}).press("Enter");
  await page.getByLabel("Motif de l’écart").fill("Deuxième écart");
  await page.getByRole("button",{name:"Enregistrer le motif"}).click();
  await page.getByRole("button",{name:"Argent reçu",exact:true}).click();
  await expect(page.getByRole("button",{name:"Rouvrir",exact:true})).toBeVisible();
  await expect(page.getByText("Deuxième écart",{exact:true})).toHaveCount(2);
  await expect(page.getByText("Écart constaté",{exact:true})).toHaveCount(2);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  expect(harness.queryRows(`SELECT count(*)::int AS n FROM app.cash_session_movements WHERE organization_id='${org}'`)).toEqual([{n:4}]);
  expect(harness.queryRows(`SELECT count(*)::int AS n FROM app.cash_handover_events WHERE organization_id='${org}' AND action='confirmed'`)).toEqual([{n:2}]);
  await captureProofScreenshot(page,testInfo,"cash-handover-repeated-confirmation");
});

test("the recipient confirms only an authorized return after an insufficient drawer is topped up", async ({ page, request, acceptance }, testInfo) => {
  const { owner, manager } = JOURNEY_FIXTURES;
  const { harness, auth } = acceptance;
  const org=randomUUID(),site=randomUUID(),member=randomUUID(),plan=randomUUID(),membership=randomUUID(),period=randomUUID(),staff=randomUUID(),ownerStaff=randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${org}','Return session','returns-${org}','active');
    INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,display_name) VALUES ('${ownerStaff}','${org}','${owner.userId}','owner','Karim'), ('${staff}','${org}','${manager.userId}','manager','Fatima');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES ('${site}','${org}','Cash site','Africa/Casablanca');
    INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES ('${org}','${staff}','${site}');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES ('${member}','${org}','${site}','Session','Member');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES ('${plan}','${org}','Monthly',1,200);
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date)
      VALUES ('${membership}','${org}','${site}','${member}','${plan}','2026-12-01','2026-12-31');
    INSERT INTO app.membership_periods(id,organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      VALUES ('${period}','${org}','${site}','${member}','${membership}','2026-12-01','2027-01-01','2026-12-01',20000);`);
  const headers={authorization:"Bearer "+auth.tokenFor(owner),"x-organization-id":org,"idempotency-key":randomUUID()};
  const paid=await request.post(LOCAL_API_URL+"/payments",{headers,data:{periodId:period,amountMinor:"20000"}});
  expect(paid.status()).toBe(201);
  const paymentId=String((await paid.json()).id);
  const cancelled=await request.post(LOCAL_API_URL+`/payments/${paymentId}/reversals`,{headers:{...headers,"idempotency-key":randomUUID()},data:{reason:"Retour membre"}});
  expect(cancelled.status()).toBe(201);
  const path=`/dashboard/cash-sessions?organization=${org}&site=${site}`;
  await signIn(page,owner);
  await page.goto(path+`&payment=${paymentId}`);
  await page.getByRole("combobox",{name:"Personne",exact:true}).selectOption({label:"Fatima"});
  await page.getByRole("button",{name:"Autoriser",exact:true}).click();
  await expect(page.getByText("Autorisation enregistrée. Le montant ne change qu’après la confirmation.")).toBeVisible();
  expect(harness.queryRows(`SELECT kind FROM app.cash_movements WHERE organization_id='${org}'`)).toEqual([{kind:"received"}]);
  await signOut(page);
  await signIn(page,manager);
  await page.setViewportSize({width:390,height:844});
  await page.goto(path);
  await expect(page.getByRole("heading",{name:"Argent à rendre"})).toBeVisible();
  await expect(page.getByText("Attendu",{exact:true})).toHaveCount(0);
  const refund=page.getByRole("button",{name:"Argent rendu",exact:true});
  await refund.click();
  await expect(page.getByText("Indiquez le fond initial de votre caisse.")).toBeVisible();
  await page.getByLabel("Fond initial (MAD)").last().fill("100");
  await refund.click();
  await expect(page.getByRole("alert").filter({hasText:"Votre caisse ne contient pas assez d'argent"})).toBeVisible();
  await expect(page.getByLabel("Fond initial (MAD)")).toHaveCount(0);
  await captureProofScreenshot(page,testInfo,"cash-return-insufficient");
  await page.getByRole("combobox",{name:"Personne qui donne l’argent",exact:true}).selectOption({label:"Karim"});
  await page.getByLabel("Montant (MAD)",{exact:true}).fill("100");
  await page.getByLabel("Motif",{exact:true}).fill("Réserve");
  await page.getByRole("button",{name:"Enregistrer l’ajout"}).click();
  await expect(page.getByText("Action enregistrée.")).toBeVisible();
  await refund.click();
  await expect(page.getByText("Argent rendu enregistré.")).toBeVisible();
  await expect(refund).toHaveCount(0);
  await page.getByLabel("Montant compté (MAD)").fill("0");
  await page.getByRole("button",{name:"Valider mon comptage"}).press("Enter");
  await expect(page.getByText("Caisse clôturée.")).toBeVisible();
  expect(harness.queryRows(`SELECT opening_minor::text,expected_minor::text,counted_minor::text FROM app.cash_sessions WHERE organization_id='${org}' AND person_auth_user_id='${manager.userId}'`)).toEqual([{opening_minor:"10000",expected_minor:"0",counted_minor:"0"}]);
  await captureProofScreenshot(page,testInfo,"cash-return-confirmed");
});
