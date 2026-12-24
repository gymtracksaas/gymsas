import test, { after } from "node:test";
import assert from "node:assert/strict";
import { closeSharedBrowser, mountComponent } from "./component-browser.mjs";

after(async () => {
  await closeSharedBrowser();
});

test("TextField wires label focus, aria-describedby, keyboard input and inline validation", async () => {
  await using screen = await mountComponent("test-support/component-pilot.fixture.tsx");
  const { page } = screen;
  await page.getByText("Email address").click();
  const input = page.getByLabel("Email address");
  assert.equal(await input.evaluate((el) => document.activeElement === el), true);
  assert.equal(await input.getAttribute("aria-describedby"), "pilot-email-hint");

  await page.keyboard.type("not-an-email");
  await page.getByRole("button", { name: "Save" }).click();
  assert.equal(await page.getByRole("alert").textContent(), "Enter a valid email address.");
  assert.equal(await input.getAttribute("aria-describedby"), "pilot-email-hint email-error");

  await input.fill("owner@gym.ma");
  await page.getByRole("button", { name: "Save" }).click();
  assert.equal(await page.getByTestId("submitted-email").textContent(), "owner@gym.ma");
  assert.deepEqual(screen.consoleErrors, []);
  assert.deepEqual(screen.pageErrors, []);
});

test("ThemeSwitch toggles dark/light mode, persists to localStorage and syncs StorageEvent", async () => {
  await using screen = await mountComponent("test-support/component-pilot.fixture.tsx", { htmlClass: "dark" });
  const { page } = screen;
  const toggle = page.getByRole("button", { name: "Mode clair" });
  await toggle.click();
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), false);
  assert.equal(await page.evaluate(() => localStorage.getItem("gymtrack-theme")), "light");
  assert.equal(await page.getByRole("button", { name: "Mode sombre" }).isVisible(), true);

  await page.evaluate(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: "gymtrack-theme", newValue: "dark" }));
  });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), true);
  assert.deepEqual(screen.consoleErrors, []);
  assert.deepEqual(screen.pageErrors, []);
});

for (const theme of ["light", "dark"]) {
  test(`shared controls expose focus, error, loading and disabled states in ${theme} mode`, async () => {
    await using screen = await mountComponent("test-support/component-pilot.fixture.tsx", { htmlClass: theme });
    const { page } = screen;
    const channel = page.getByLabel("Notification channel");
    const save = page.getByRole("button", { name: "Save" });
    assert.equal(await channel.inputValue(), "Email");
    await page.getByLabel("Email address").focus();
    await page.keyboard.press("Tab");
    assert.equal(await channel.evaluate((element) => element.matches(":focus-visible")), true);
    await save.click();
    assert.equal(await page.getByRole("alert").textContent(), "Enter a valid email address.");
    await page.getByRole("button", { name: "Start loading" }).click();
    assert.equal(await page.locator("form").getAttribute("aria-busy"), "true");
    assert.equal(await channel.isDisabled(), true);
    assert.equal(await save.isDisabled(), true);
    await page.getByRole("button", { name: "Stop loading" }).click();
    assert.equal(await page.locator("form").getAttribute("aria-busy"), "false");
    assert.equal(await save.isEnabled(), true);
    assert.deepEqual(screen.consoleErrors, []);
    assert.deepEqual(screen.pageErrors, []);
  });
}
