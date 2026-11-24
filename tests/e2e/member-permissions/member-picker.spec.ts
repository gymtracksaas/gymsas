import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";

import { test, expect } from "./journey-fixtures.ts";
import { signIn, membershipMemberPicker, chooseMembershipMember } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from "./local-harness.ts";

test.use({ activatedActions: [] });
test.setTimeout(180_000);

const owner = JOURNEY_FIXTURES.owner;
const primary = JOURNEY_SITES.primary;
const secondary = JOURNEY_SITES.secondary;

function creationUrl(): string {
  return `${LOCAL_WEB_URL}/dashboard/memberships/new?organization=${encodeURIComponent(owner.organizationId)}`;
}

function dates(): { start: string; end: string } {
  const now = new Date();
  const format = (offset: number) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  return { start: format(0), end: format(30) };
}

async function fillMembership(page: Page, planName: string) {
  const { start, end } = dates();
  await page.getByLabel("Plan", { exact: true }).selectOption({ label: planName });
  await page.getByLabel("Start date", { exact: true }).fill(start);
  await page.getByLabel("End date", { exact: true }).fill(end);
  await page.getByLabel("Recorded status", { exact: true }).selectOption("active");
  return { start, end };
}

test("search reaches a member beyond the former first page and submits the exact record", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const planId = randomUUID();
  const planName = `Picker Plan ${stamp} · 120.00 MAD`;
  const members = Array.from({ length: 101 }, (_, index) => ({
    id: randomUUID(),
    firstName: `Bulk${stamp}${String(index + 1).padStart(3, "0")}`,
  }));
  const target = members[100]!;

  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, currency, is_active)
      VALUES ('${planId}', '${owner.organizationId}', 'Picker Plan ${stamp}', 1, 120.00, 'MAD', true);
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES
      ${members
        .map(
          (member) =>
            `('${member.id}', '${owner.organizationId}', '${primary.id}', '${member.firstName}', 'Picker', 'active')`,
        )
        .join(",\n")};
  `);

  try {
    await signIn(page, owner);
    await page.goto(creationUrl());
    await page.getByRole("combobox", { name: "Site", exact: true }).selectOption({ label: primary.name });

    const picker = membershipMemberPicker(page);
    await picker.click();
    const listbox = page.getByRole("listbox", { name: "Active member" });
    await expect(listbox.getByRole("option"), "the first page is bounded to ten rows").toHaveCount(10);

    await chooseMembershipMember(page, `${target.firstName} Picker`);
    await expect(page.locator('textarea[name="memberId"]')).toHaveValue(target.id);
    await fillMembership(page, planName);
    await page.getByRole("button", { name: "Create membership", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/, { timeout: 30_000 });

    const rows = acceptance.harness.queryRows(
      `SELECT customer_id::text AS customer_id, site_id::text AS site_id FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id = '${target.id}'`,
    );
    expect(rows, "exactly the 101st member was persisted").toHaveLength(1);
    expect(rows[0]?.site_id, "the membership uses the selected site").toBe(primary.id);
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id IN (${members.map((member) => `'${member.id}'`).join(",")});
      DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND id IN (${members.map((member) => `'${member.id}'`).join(",")});
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

async function pickerValue(page: Page): Promise<string> {
  return membershipMemberPicker(page).inputValue();
}

test("changing site clears the selected member and scopes duplicate names to the new site", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const planId = randomUUID();
  const primaryMember = randomUUID();
  const secondaryMember = randomUUID();
  const label = `Duplicate${stamp} Name`;

  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, currency, is_active)
      VALUES ('${planId}', '${owner.organizationId}', 'Scope Plan ${stamp}', 1, 90.00, 'MAD', true);
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES
      ('${primaryMember}', '${owner.organizationId}', '${primary.id}', 'Duplicate${stamp}', 'Name', 'active'),
      ('${secondaryMember}', '${owner.organizationId}', '${secondary.id}', 'Duplicate${stamp}', 'Name', 'active');
  `);

  try {
    await signIn(page, owner);
    await page.goto(creationUrl());
    const site = page.getByRole("combobox", { name: "Site", exact: true });
    await site.selectOption({ label: primary.name });
    await chooseMembershipMember(page, label);
    await expect(page.locator('textarea[name="memberId"]')).toHaveValue(primaryMember);

    await site.selectOption({ label: secondary.name });
    await expect(page.locator('textarea[name="memberId"]'), "a scope change clears the old member id").toHaveValue("");
    expect(await pickerValue(page), "a scope change clears the old label").toBe("");

    const submit = page.getByRole("button", { name: "Create membership", exact: true });
    await submit.click();
    await expect(page, "submission is blocked until a member is selected").toHaveURL(/\/dashboard\/memberships\/new/);
    expect(
      acceptance.harness.queryRows(
        `SELECT id FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id IN ('${primaryMember}','${secondaryMember}')`,
      ),
      "no membership is written without a selected member",
    ).toHaveLength(0);

    await chooseMembershipMember(page, label);
    await fillMembership(page, `Scope Plan ${stamp} · 90.00 MAD`);
    await submit.click();
    await expect(page).toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/, { timeout: 30_000 });
    expect(
      acceptance.harness.queryRows(
        `SELECT customer_id::text AS customer_id, site_id::text AS site_id FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id = '${secondaryMember}'`,
      ),
    ).toEqual([{ customer_id: secondaryMember, site_id: secondary.id }]);
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id IN ('${primaryMember}','${secondaryMember}');
      DELETE FROM app.customers WHERE id IN ('${primaryMember}','${secondaryMember}');
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

test("keyboard selection, retry and narrow viewport keep the picker usable", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const memberId = randomUUID();
  const planId = randomUUID();
  const firstName = `Keyboard${stamp}`;

  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, currency, is_active)
      VALUES ('${planId}', '${owner.organizationId}', 'Keyboard Plan ${stamp}', 1, 80.00, 'MAD', true);
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
      VALUES ('${memberId}', '${owner.organizationId}', '${primary.id}', '${firstName}', 'Picker', 'active');
  `);

  try {
    await signIn(page, owner);
    await page.goto(creationUrl());
    await page.getByRole("combobox", { name: "Site", exact: true }).selectOption({ label: primary.name });
    const picker = membershipMemberPicker(page);

    await test.step("select with the keyboard and close with Escape", async () => {
      await picker.fill(firstName);
      const option = page.getByRole("option", { name: `${firstName} Picker`, exact: false });
      await expect(option).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(picker).toHaveValue(`${firstName} Picker`);
      await page.getByRole("button", { name: "Show members", exact: true }).click();
      await expect(page.getByRole("listbox", { name: "Active member" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("listbox", { name: "Active member" })).toBeHidden();
      await expect(picker).toBeFocused();
    });

    await test.step("offer a retry after a failed search", async () => {
      let failNext = true;
      await page.route("**/dashboard/memberships**", async (route) => {
        if (route.request().method() === "POST" && failNext) {
          failNext = false;
          await route.abort();
          return;
        }
        await route.continue();
      });
      await picker.fill(firstName.slice(0, 6));
      await expect(page.getByRole("alert").filter({ hasText: "Member search is unavailable." })).toBeVisible();
      await expect(page.getByText("No active members", { exact: false })).toHaveCount(0);
      await page.unroute("**/dashboard/memberships**");
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(page.getByRole("option", { name: `${firstName} Picker`, exact: false })).toBeVisible();
    });

    await test.step("keep the popup inside a narrow viewport", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(creationUrl());
      await page.getByRole("combobox", { name: "Site", exact: true }).selectOption({ label: primary.name });
      await membershipMemberPicker(page).click();
      const listbox = page.getByRole("listbox", { name: "Active member" });
      await expect(listbox).toBeVisible();
      await expect(listbox.getByRole("option").first()).toBeVisible();
      const box = await listbox.boundingBox();
      expect(box, "the listbox has a measurable box").not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    });
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});
