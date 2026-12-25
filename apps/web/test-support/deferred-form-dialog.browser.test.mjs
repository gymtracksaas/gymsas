import test, { after } from "node:test";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { closeSharedBrowser, mountComponent } from "./component-browser.mjs";

after(closeSharedBrowser);

const fixture = "test-support/deferred-form-dialog.fixture.tsx";

test("a ready form opens without inserting the loading status into the page", async () => {
  await using screen = await mountComponent(fixture);
  const { page } = screen;
  await page.evaluate(() => {
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element &&
              (node.matches('[role="status"]') || node.querySelector('[role="status"]'))) {
            document.body.dataset.loadingShown = "true";
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole("button", { name: "Open fast form" }).click();
  await expect(page.getByRole("dialog").getByRole("textbox")).toBeVisible();
  assert.equal(await page.locator("body").getAttribute("data-loading-shown"), null);
  assert.deepEqual(screen.pageErrors, []);
});

test("a slow form keeps its dialog and focus when the content arrives", async () => {
  await using screen = await mountComponent(fixture);
  const { page } = screen;
  await page.getByRole("button", { name: "Open slow form" }).click();
  const dialog = page.getByRole("dialog", { name: "Membership" });
  await expect(dialog.getByRole("status")).toHaveText("Chargement du formulaire");
  await dialog.evaluate((element) => { element.dataset.originalDialog = "true"; });
  const close = dialog.getByRole("button", { name: "Close form" });
  await close.focus();
  await page.evaluate(() => document.dispatchEvent(new Event("resolve-form")));
  const field = dialog.getByRole("textbox");
  await expect(field).toBeVisible();
  await expect(dialog.getByRole("status")).toHaveCount(0);
  await expect(dialog).toHaveAttribute("data-original-dialog", "true");
  await expect(close).toBeFocused();
  await field.click();
  await page.keyboard.type("Gymtrack");
  await expect(field).toHaveValue("Gymtrack");
  assert.deepEqual(screen.pageErrors, []);
});

test("dismissing a pending dialog discards its unfinished form", async () => {
  await using screen = await mountComponent(fixture);
  const { page } = screen;
  await page.getByRole("button", { name: "Open slow form" }).click();
  await expect(page.getByRole("status")).toHaveText("Chargement du formulaire");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.evaluate(() => document.dispatchEvent(new Event("resolve-form")));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.deepEqual(screen.pageErrors, []);
});

test("Escape before a pending dialog appears cancels the form", async () => {
  await using screen = await mountComponent(fixture);
  const { page } = screen;
  await page.getByRole("button", { name: "Open slow form" }).click();
  await expect(page.locator("main")).toHaveAttribute("data-form-requested", "true");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("main")).not.toHaveAttribute("data-form-requested", "true");
  await page.evaluate(() => document.dispatchEvent(new Event("resolve-form")));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.deepEqual(screen.pageErrors, []);
});
