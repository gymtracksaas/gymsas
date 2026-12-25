import test, { after } from "node:test";
import assert from "node:assert/strict";
import { closeSharedBrowser, mountComponent } from "./component-browser.mjs";

after(async () => {
  await closeSharedBrowser();
});

test("TimeZoneCombobox searches by city, capitals, Morocco/Maroc, keeps previous zone on unknown text, and submits exact IANA name", async () => {
  await using screen = await mountComponent("test-support/time-zone-combobox.fixture.tsx");
  const { page } = screen;
  const input = page.getByTestId("standalone-form").getByRole("combobox", { name: "Fuseau horaire" });
  assert.equal(await input.inputValue(), "Africa/Casablanca");
  await input.click();
  await input.fill("maroc");
  await page.getByRole("option", { name: /Africa\/Casablanca/ }).waitFor({ state: "visible" });
  await input.fill("NotARealZone");
  await page.getByText(/Aucun fuseau horaire ne correspond à/).first().waitFor({ state: "visible" });
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Save standalone" }).click();
  assert.equal(await page.getByTestId("submitted-zone").textContent(), "Africa/Casablanca");
  await input.click();
  await input.fill("new york");
  await page.getByRole("option", { name: /America\/New York/ }).click();
  assert.equal(await input.inputValue(), "America/New York");
  await page.getByRole("button", { name: "Save standalone" }).click();
  assert.equal(await page.getByTestId("submitted-zone").textContent(), "America/New_York");
  const legacyInput = page.getByRole("combobox", { name: "Legacy time zone" });
  assert.equal(await legacyInput.inputValue(), "UTC");
  await legacyInput.click();
  await legacyInput.fill("NotARealZone");
  await page.getByText(/No time zone matches/).first().waitFor({ state: "visible" });
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Save legacy" }).click();
  assert.equal(await page.getByTestId("submitted-zone").textContent(), "UTC");
  await page.getByRole("button", { name: "Trigger error" }).click();
  assert.equal(await input.getAttribute("aria-invalid"), "true");
  const alertHandle1 = await page.getByRole("alert").elementHandle();
  assert.ok(alertHandle1);
  await page.getByRole("button", { name: "Trigger error" }).click();
  const isSameNode = await page.evaluate((el) => document.querySelector('[role="alert"]') === el, alertHandle1);
  assert.equal(isSameNode, false, "repeated invalid submit should remount alert for assistive technology");

  assert.deepEqual(screen.consoleErrors, []);
  assert.deepEqual(screen.pageErrors, []);
});

test("TimeZoneCombobox inside Dialog supports keyboard selection and Escape closes list before dialog", async () => {
  await using screen = await mountComponent("test-support/time-zone-combobox.fixture.tsx");
  const { page } = screen;
  await page.getByRole("button", { name: "Open site dialog" }).click();
  const dialog = page.getByRole("dialog", { name: "Modifier le site" });
  await dialog.waitFor({ state: "visible" });

  const combo = dialog.getByRole("combobox", { name: "Dialog time zone" });
  await combo.click();
  await combo.fill("paris");
  await page.getByRole("option", { name: /Europe\/Paris/ }).waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await combo.getAttribute("aria-expanded"), "false");
  await combo.fill("paris");
  await page.getByRole("option", { name: /Europe\/Paris/ }).waitFor({ state: "visible" });
  await page.keyboard.press("Enter");
  assert.equal(await combo.inputValue(), "Europe/Paris");
  await dialog.getByRole("button", { name: "Save dialog" }).click();
  assert.equal(await page.getByTestId("submitted-zone").textContent(), "Europe/Paris");
  await page.getByRole("button", { name: "Open site dialog" }).click();
  await dialog.waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  assert.deepEqual(screen.consoleErrors, []);
  assert.deepEqual(screen.pageErrors, []);
});

for (const theme of ["light", "dark"]) {
  for (const viewport of [
    { name: "desktop", width: 1280, height: 800 },
    { name: "mobile", width: 412, height: 915 },
  ]) {
    test(`TimeZoneCombobox meets 44px touch targets and zero overflow on ${viewport.name} in ${theme} theme`, async () => {
      await using screen = await mountComponent("test-support/time-zone-combobox.fixture.tsx", { htmlClass: theme });
      const { page } = screen;
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const input = page.getByTestId("standalone-form").getByRole("combobox", { name: "Fuseau horaire" });
      await input.click();
      await input.fill("casa");
      const option = page.getByRole("option", { name: /Africa\/Casablanca/ });
      await option.waitFor({ state: "visible" });

      const inputClass = (await input.getAttribute("class")) ?? "";
      const triggerClass = (await page.getByTestId("standalone-form").getByRole("button", { name: "Afficher les choix" }).first().getAttribute("class")) ?? "";
      const optionClass = (await option.getAttribute("class")) ?? "";
      assert.match(inputClass, /\bh-11\b/, "input must use 44px h-11 touch target");
      assert.match(triggerClass, /\bw-11\b/, "trigger must use 44px w-11 touch target");
      assert.match(optionClass, /\bmin-h-11\b/, "option must use 44px min-h-11 touch target");
      const optionBox = await option.boundingBox();
      assert.ok(optionBox && optionBox.x >= 0 && optionBox.x + optionBox.width <= viewport.width + 1, "popup overflows viewport horizontally");

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      assert.equal(overflow, false, "page has horizontal overflow");
      assert.deepEqual(screen.consoleErrors, []);
      assert.deepEqual(screen.pageErrors, []);
    });
  }
}
