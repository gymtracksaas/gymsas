import test, { after } from "node:test";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { closeSharedBrowser, mountComponent } from "./component-browser.mjs";

after(async () => {
  await closeSharedBrowser();
});

test("PlanForm renders Currency as fixed MAD with explanation and skips it on Tab in Add and Edit modes", async () => {
  for (const mode of ["create", "edit"]) {
    await using screen = await mountComponent("test-support/plan-creation.fixture.tsx");
    const { page, origin } = screen;
    await page.goto(`${origin}/?mode=${mode}`);
    const currency = page.getByLabel("Devise", { exact: true });
    await expect(currency).toBeVisible();

    await expect(currency).toBeDisabled();
    await expect(currency).toHaveValue("MAD");
    assert.equal(await currency.getAttribute("aria-describedby"), "currency-help");
    await expect(page.locator("#currency-help")).toHaveText("Tous les prix sont en dirhams marocains (MAD).");

    const price = page.getByLabel("Prix", { exact: true });
    await price.focus();
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "isActive",
      `${mode}: Tab from Price skips Currency and focuses Status`,
    );

    assert.deepEqual(screen.consoleErrors, []);
    assert.deepEqual(screen.pageErrors, []);
  }
});

test("PlanForm guards rapid double submission and keeps values on refused or unconfirmed results", async () => {
  await using slowScreen = await mountComponent("test-support/plan-creation.fixture.tsx");
  await slowScreen.page.goto(`${slowScreen.origin}/?mode=slow`);
  await slowScreen.page.getByLabel("Nom de la formule", { exact: true }).fill("Student");
  await slowScreen.page.getByLabel("Prix", { exact: true }).fill("200");
  const submit = slowScreen.page.getByRole("button", { name: "Ajouter la formule", exact: true });
  await submit.click();
  await expect(slowScreen.page.getByRole("button", { name: "Enregistrement…", exact: true })).toBeDisabled();
  await slowScreen.page.getByLabel("Nom de la formule", { exact: true }).press("Enter");
  await slowScreen.page.evaluate(() => document.dispatchEvent(new Event("resolve-submit")));
  await expect(slowScreen.page.getByTestId("done-count")).toHaveText("1");
  await expect(slowScreen.page.getByTestId("submit-count")).toHaveText("1");
  assert.deepEqual(slowScreen.consoleErrors, []);
  assert.deepEqual(slowScreen.pageErrors, []);

  await using uncertainScreen = await mountComponent("test-support/plan-creation.fixture.tsx");
  await uncertainScreen.page.goto(`${uncertainScreen.origin}/?mode=uncertain`);
  await uncertainScreen.page.getByLabel("Nom de la formule", { exact: true }).fill("Student");
  await uncertainScreen.page.getByLabel("Prix", { exact: true }).fill("200");
  await uncertainScreen.page.getByRole("button", { name: "Ajouter la formule", exact: true }).click();
  await expect(uncertainScreen.page.getByRole("alert")).toContainText("Rechargez les formules avant de réessayer");
  await expect(uncertainScreen.page.getByRole("status")).toHaveCount(0);
  await expect(uncertainScreen.page.getByLabel("Nom de la formule", { exact: true })).toHaveValue("Student");
  assert.deepEqual(uncertainScreen.consoleErrors, []);
  assert.deepEqual(uncertainScreen.pageErrors, []);
});

test("PlanCreatedBanner announces status once, receives focus, and strips created from the URL", async () => {
  await using screen = await mountComponent("test-support/plan-creation.fixture.tsx", {
    viewport: { width: 412, height: 915 },
  });
  const { page, origin } = screen;
  const orgId = "00000000-0000-4000-8000-000000000001";
  const planId = "00000000-0000-4000-8000-000000000020";
  const longName = "Student Annual Unlimited Access With Morning Pool And Locker Bundle";
  await page.goto(`${origin}/dashboard/plans?mode=banner&organization=${orgId}&created=${planId}&name=${encodeURIComponent(longName)}`);
  const status = page.getByRole("status");
  await expect(status).toBeVisible();

  await expect(status).toHaveCount(1);
  await expect(status).toHaveText(`Formule créée : ${longName}`);
  await expect(status).toBeFocused();
  const currentUrl = new URL(page.url());
  assert.equal(currentUrl.searchParams.get("organization"), orgId);
  assert.equal(currentUrl.searchParams.has("created"), false, "created query parameter is removed via replaceState");
  assert.deepEqual(screen.consoleErrors, []);
  assert.deepEqual(screen.pageErrors, []);
});
