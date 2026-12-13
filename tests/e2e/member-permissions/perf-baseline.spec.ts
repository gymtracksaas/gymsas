import { randomUUID } from "node:crypto";
import { membersUrl, signIn } from "./browser-steps.ts";
import { expect, noCustomActionsTest as test } from "./journey-fixtures.ts";
import { JOURNEY_FIXTURES, JOURNEY_ORGANIZATIONS } from "./local-harness.ts";
import { profilePage } from "./performance.ts";

test("profile a fresh login, repeated navigation and two concurrent gyms", async ({ page, browser }, info) => {
  await signIn(page, JOURNEY_FIXTURES.owner);
  await expect(page).toHaveURL(/\/dashboard(?:\?|$)/);
  const widgets = page.locator("#cash-overview-heading, #expiring-deadlines-heading, #expired-deadlines-heading");
  await expect(widgets).toHaveCount(3);
  const documentStart = await page.evaluate(() => performance.timeOrigin);
  for (let pass = 0; pass < 3; pass++) {
    const menu = page.getByRole("button", { name: "Open navigation", exact: true });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole("link", { name: "Members", exact: true }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: "Members", exact: true })).toBeVisible();
    if (await menu.isVisible()) await menu.click();
    await page.getByRole("link", { name: "Dashboard", exact: true }).first().click();
    await expect(page).toHaveURL(/\/dashboard(?:\?|$)/);
    await expect(widgets).toHaveCount(3);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart);
  }
  await page.reload();
  await expect(widgets).toHaveCount(3);
  expect(await page.evaluate(() => performance.timeOrigin)).toBeGreaterThan(documentStart);
  const context = await browser.newContext({ viewport: page.viewportSize(), isMobile: info.project.use.isMobile, hasTouch: info.project.use.hasTouch });
  try {
    await profilePage(await context.newPage(), async (other) => {
      await signIn(other, JOURNEY_FIXTURES.multiOrganization);
      await expect(other).toHaveURL(/\/select-organization/);
      for (let pass = 0; pass < 3; pass++) {
        await Promise.all(([page, other] as const).map(async (tab, index) => {
          const gym = index === 0 ? JOURNEY_ORGANIZATIONS.primary : JOURNEY_ORGANIZATIONS.secondary;
          const url = membersUrl(gym.id);
          await tab.goto(url);
          await expect(tab).toHaveURL(url);
          await expect(tab.getByRole("heading", { level: 1, name: "Members", exact: true })).toBeVisible();
        }));
      }
    }, info, "secondary");
  } finally {
    await context.close();
  }
});

test("profile member search, intercepted edit and save", async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const member = randomUUID();
  const name = "Profile" + member.slice(0, 8);
  acceptance.harness.adminSql(`INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
    VALUES ('${member}', '${owner.organizationId}', '${owner.siteId}', '${name}', 'Journey', 'active')`);
  try {
    await signIn(page, owner);
    await page.goto(membersUrl(owner.organizationId));
    await page.getByLabel("Search members", { exact: true }).fill(name);
    await expect(page).toHaveURL((url) => url.searchParams.get("q") === name);
    await page.getByRole("link", { name: "View member", exact: true }).click();
    await page.getByRole("link", { name: "Edit member", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Edit member", exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("First name", { exact: true }).fill("Updated");
    await dialog.getByRole("button", { name: "Save member", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { level: 1, name: "Updated Journey" })).toBeVisible();
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE id = '${member}'`);
  }
});
