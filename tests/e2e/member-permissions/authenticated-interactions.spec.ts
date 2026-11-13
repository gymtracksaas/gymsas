import { test, expect } from "./journey-fixtures.ts";
import { addMemberControl, membersUrl, signIn } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, LOCAL_WEB_URL } from "./local-harness.ts";

test.use({ activatedActions: [] });

test("Owner logout, protected history and re-entry keep organization scope", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const organizationId = owner.organizationId;
  await test.step("open the Owner member list", async () => {
    await signIn(page, owner);
    await page.goto(membersUrl(organizationId));
    await expect(page.getByRole("heading", { name: "Members", exact: true }), "the signed-in Owner sees the scoped member list").toBeVisible();
  });
  await test.step("log out and use Back against a protected page", async () => {
    await page.getByRole("button", { name: "Log out", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    await expect(page, "history navigation must return to the login boundary").toHaveURL(/\/login(?:\?|$)/);
  });
  await test.step("sign in again and confirm the original organization", async () => {
    await signIn(page, owner);
    await page.goto(membersUrl(organizationId));
    await expect(page.getByRole("heading", { name: "Members", exact: true }), "re-entry restores an authorized positive page").toBeVisible();
    await expect(page.getByRole("link", { name: "View member", exact: true }).first(), "the page contains an in-scope member link").toHaveAttribute("href", /organization=/);
  });
});

test("Owner add-member dialog supports keyboard dismissal and return focus", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  const trigger = addMemberControl(page);
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Add member" });
  await expect(dialog, "keyboard activation opens the member form").toBeVisible();
  await expect(dialog.getByLabel("First name", { exact: true }), "the first field is available to keyboard users").toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByLabel("Last name", { exact: true }), "Tab advances within the form").toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog, "Escape closes the modal").toBeHidden();
  await expect(trigger, "closing returns focus to the dialog trigger").toBeFocused();
  await expect(page, "the narrow viewport has no document-level horizontal overflow").toHaveJSProperty("scrollWidth", await page.evaluate(() => document.documentElement.clientWidth));
});

test("logout control is absent from public login", async ({ page }) => {
  await page.goto(`${LOCAL_WEB_URL}/login`);
  await expect(page.getByRole("button", { name: "Log out", exact: true }), "public login does not offer an authenticated logout action").toHaveCount(0);
});
