import { test, expect } from "./journey-fixtures.ts";
import { addMemberControl, membersUrl, signIn } from "./browser-steps.ts";
import { JOURNEY_FIXTURES } from "./local-harness.ts";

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
    await expect(page.getByRole("button", { name: "Sign in", exact: true }), "logged-out history renders the login form").toBeVisible();
    await page.goto(membersUrl(organizationId));
    await expect(page, "direct protected navigation also requires sign-in").toHaveURL(/\/login(?:\?|$)/);
  });
  await test.step("sign in again and confirm the original organization", async () => {
    await signIn(page, owner);
    await page.goto(membersUrl(organizationId));
    await expect(page.getByRole("heading", { name: "Members", exact: true }), "re-entry restores an authorized positive page").toBeVisible();
    await expect(page, "re-entry preserves the original organization").toHaveURL(membersUrl(organizationId));
  });
});

test("Owner add-member dialog supports keyboard dismissal and return focus", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  const trigger = addMemberControl(page);
  const dialog = page.getByRole("dialog", { name: "Add member" });
  await test.step("open and traverse the narrow dialog using the keyboard", async () => {
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(dialog, "keyboard activation opens the member form").toBeVisible();
    await expect(dialog, "the dialog fits within the narrow viewport").toBeInViewport({ ratio: 1 });
    await expect(dialog.getByLabel("Site", { exact: true }), "initial focus reaches the first form field").toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("First name", { exact: true }), "Tab advances to first name").toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("Last name", { exact: true }), "Tab remains inside the form").toBeFocused();
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await cancel.focus();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close add member dialog", exact: true }), "Tab wraps from the final control inside the modal").toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(cancel, "reverse traversal stays trapped inside the modal").toBeFocused();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), {
      message: "the open dialog does not cause document-level horizontal overflow",
    }).toBeLessThanOrEqual(1);
  });
  await test.step("dismiss without saving and return focus", async () => {
    await page.keyboard.press("Escape");
    await expect(dialog, "Escape closes the modal").toBeHidden();
    await expect(trigger, "closing returns focus to the dialog trigger").toBeFocused();
  });
});
