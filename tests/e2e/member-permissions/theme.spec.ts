import { test, expect } from "./journey-fixtures.ts";
import { signIn, addMemberControl, membersUrl } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, LOCAL_WEB_URL } from "./local-harness.ts";

test.use({ activatedActions: [] });

test("appearance persists across navigation, reloads and tabs with readable forms", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await signIn(page, owner);
  await page.goto(membersUrl(owner.organizationId));
  await page.getByRole("button", { name: "Light mode", exact: true }).filter({ visible: true }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await addMemberControl(page).click();
  const dialog = page.getByRole("dialog", { name: "Add member" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(dialog.getByLabel("First name", { exact: true })).toHaveCSS("color", "rgb(24, 33, 29)");
  await page.reload();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.goto(`${LOCAL_WEB_URL}/dashboard/plans/new?organization=${owner.organizationId}`);
  const currency = page.getByLabel("Currency", { exact: true });
  await expect(currency).toHaveCSS("color", "rgb(24, 33, 29)");
  const second = await page.context().newPage();
  await second.goto(`${LOCAL_WEB_URL}/login`);
  await second.getByRole("button", { name: "Dark mode", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("banner").getByRole("button", { name: "Light mode", exact: true }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  const navigation = page.getByRole("dialog", { name: "Navigation" });
  await expect(navigation).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await second.close();
});
