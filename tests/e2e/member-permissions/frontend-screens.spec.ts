import { randomUUID } from "node:crypto";

import { test, expect } from "./journey-fixtures.ts";
import { signIn } from "./browser-steps.ts";
import {
  JOURNEY_FIXTURES,
  JOURNEY_SITES,
  LOCAL_WEB_URL,
} from "./local-harness.ts";

test.setTimeout(240_000);

const owner = JOURNEY_FIXTURES.owner;
const site = JOURNEY_SITES.primary;
const organizationQuery = `organization=${encodeURIComponent(owner.organizationId)}`;

function dashboard(path: string): string {
  return `${LOCAL_WEB_URL}${path}?${organizationQuery}`;
}

async function expectRendered(page: import("@playwright/test").Page, label: string) {
  await expect(page.getByRole("heading", { level: 1 }), `${label} renders one page heading`).toBeVisible();
  await expect(page.locator("body"), `${label} does not render an application error`).not.toContainText(
    "Application error",
  );
  await expect(page.locator("main"), `${label} renders a main landmark`).not.toHaveCount(0);
}

test("every staff page renders for an Owner across desktop routes", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const memberId = randomUUID();
  const planId = randomUUID();
  const membershipId = randomUUID();

  acceptance.harness.adminSql(`
    INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
    VALUES ('${memberId}', '${owner.organizationId}', '${site.id}', 'Screen${stamp}', 'Member', 'active');
    INSERT INTO app.membership_plans (id, organization_id, name, duration_months, price, currency, is_active)
    VALUES ('${planId}', '${owner.organizationId}', 'Screen ${stamp}', 1, 100, 'MAD', true);
    INSERT INTO app.memberships (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
    VALUES ('${membershipId}', '${owner.organizationId}', '${site.id}', '${memberId}', '${planId}', CURRENT_DATE - 1, CURRENT_DATE + 30, 'active');
  `);

  try {
    await signIn(page, owner);

    const routes: Array<{ path: string; label: string }> = [
      { path: "/dashboard", label: "Dashboard" },
      { path: "/dashboard/members", label: "Members" },
      { path: `/dashboard/members/${memberId}`, label: "Member detail" },
      { path: `/dashboard/members/${memberId}/edit`, label: "Member edit" },
      { path: "/dashboard/members/new", label: "Member creation" },
      { path: "/dashboard/plans", label: "Plans" },
      { path: `/dashboard/plans/${planId}`, label: "Plan detail" },
      { path: `/dashboard/plans/${planId}/edit`, label: "Plan edit" },
      { path: "/dashboard/plans/new", label: "Plan creation" },
      { path: "/dashboard/memberships", label: "Memberships" },
      { path: `/dashboard/memberships/${membershipId}`, label: "Membership detail" },
      { path: `/dashboard/memberships/${membershipId}/edit`, label: "Membership edit" },
      { path: "/dashboard/memberships/new", label: "Membership creation" },
      { path: "/dashboard/staff", label: "Staff" },
      { path: `/dashboard/staff/${JOURNEY_FIXTURES.scopedStaff.staffMembershipId}`, label: "Staff detail" },
      { path: "/dashboard/roles", label: "Roles" },
      { path: `/dashboard/roles/${JOURNEY_FIXTURES.scopedStaff.customRoleId}`, label: "Role detail" },
      { path: "/dashboard/roles/new", label: "Role creation" },
      { path: "/dashboard/sites", label: "Sites" },
      { path: "/dashboard/deadlines", label: "Deadlines" },
    ];

    for (const route of routes) {
      await test.step(`render ${route.label}`, async () => {
        const response = await page.goto(dashboard(route.path));
        expect(response?.status(), `${route.label} responds successfully`).toBeLessThan(400);
        await expectRendered(page, route.label);
      });
    }

    await test.step("persist light and dark themes", async () => {
      await page.goto(dashboard("/dashboard"));
      await expect(page.locator("html")).toHaveClass(/dark/);
      await page.getByRole("button", { name: "Light mode", exact: true }).click();
      await expect(page.locator("html")).not.toHaveClass(/dark/);
      await page.reload();
      await expect(page.locator("html")).not.toHaveClass(/dark/);
      await page.getByRole("button", { name: "Dark mode", exact: true }).click();
      await expect(page.locator("html")).toHaveClass(/dark/);
    });

    await test.step("open the intercepted member edit route through client navigation", async () => {
      await page.goto(dashboard("/dashboard/members"));
      await page.getByRole("link", { name: "View member" }).first().click();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByRole("link", { name: "Edit member" })).toBeVisible();
    });
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.memberships WHERE id = '${membershipId}';
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

test("platform administration pages render for a Platform Admin", async ({ page }) => {
  await signIn(page, JOURNEY_FIXTURES.platformAdmin);

  const routes: Array<{ path: string; label: string }> = [
    { path: "/admin", label: "Admin entry" },
    { path: "/admin/organizations", label: "Organization directory" },
    { path: "/admin/organizations/new", label: "Organization provisioning" },
    { path: "/admin/applications", label: "Application queue" },
  ];

  for (const route of routes) {
    await test.step(`render ${route.label}`, async () => {
      const response = await page.goto(`${LOCAL_WEB_URL}${route.path}`);
      expect(response?.status(), `${route.label} responds successfully`).toBeLessThan(400);
      await expectRendered(page, route.label);
    });
  }
});

test("public screens render without an authenticated workspace", async ({ page }) => {
  for (const route of [
    { path: "/", label: "Landing page" },
    { path: "/book-demo", label: "Demo request" },
    { path: "/login", label: "Sign in" },
  ]) {
    await test.step(`render ${route.label}`, async () => {
      const response = await page.goto(`${LOCAL_WEB_URL}${route.path}`);
      expect(response?.status(), `${route.label} responds successfully`).toBeLessThan(400);
      await expectRendered(page, route.label);
    });
  }
});

test("narrow viewport navigation, dialog focus and theme switching", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto(dashboard("/dashboard"));
  await expectRendered(page, "Dashboard at a narrow width");

  await test.step("open and dismiss the navigation dialog with the keyboard", async () => {
    const open = page.getByRole("button", { name: "Open navigation", exact: true });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Navigation", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Members", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  await test.step("navigate to a section and keep the dialog closed", async () => {
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
    await page.getByRole("dialog", { name: "Navigation", exact: true }).getByRole("link", { name: "Members", exact: true }).click();
    await expect(page).toHaveURL((url) =>
      url.pathname === "/dashboard/members" && url.searchParams.get("organization") === owner.organizationId,
    );
    await expect(page.getByRole("dialog", { name: "Navigation", exact: true })).toBeHidden();
    await expectRendered(page, "Members at a narrow width");
  });

  await test.step("switch themes from the narrow header", async () => {
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.getByRole("button", { name: "Light mode", exact: true }).click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await page.getByRole("button", { name: "Dark mode", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
  });
});
