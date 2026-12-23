import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "./journey-fixtures.ts";

import {
  JOURNEY_FIXTURES,
  JOURNEY_ORGANIZATIONS,
  JOURNEY_SITES,
  LOCAL_WEB_URL,
  LOCAL_API_URL,
} from "./local-harness.ts";
import {
  addMemberControl,
  editMemberUrl,
  memberUrl,
  membersUrl,
  signIn,
} from "./browser-steps.ts";

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(120_000);

function requiredText(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Expected row field ${key} to be a non-empty string`);
  }
  return value;
}

function memberIdFromDetailUrl(url: string): string {
  const match = /\/dashboard\/members\/([0-9a-f-]{36})/i.exec(url);
  if (!match?.[1]) {
    throw new Error(`Expected a member detail URL, saw ${url}`);
  }
  return match[1];
}

function memberRecord(page: Page, firstName: string) {
  return page.getByRole("listitem").filter({ hasText: firstName });
}

function plansUrl(organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/plans?organization=${organizationId}`;
}

async function createMemberAtSite(
  page: Page,
  organizationId: string,
  siteId: string,
  firstName: string,
): Promise<void> {
  await page.goto(membersUrl(organizationId));
  await addMemberControl(page).click();
  const dialog = page.getByRole("dialog", { name: "Add member" });
  await dialog.getByLabel("Site", { exact: true }).selectOption(siteId);
  await dialog.getByLabel("First name", { exact: true }).fill(firstName);
  await dialog.getByLabel("Last name", { exact: true }).fill("Scope");
  await dialog.getByRole("button", { name: "Create member" }).click();
  await expect(
    page,
    "the scoped create lands on its detail page",
  ).toHaveURL(/\/dashboard\/members\/[0-9a-f-]{36}/, { timeout: 30_000 });
}

test.describe("session scope isolation", () => {
  test("the overview enforces organization scope and Manager cash privacy", async ({ acceptance, request }) => {
    const manager = JOURNEY_FIXTURES.manager;
    const token = acceptance.auth.tokenFor(manager);
    const overview = (organizationId: string) => request.get(`${LOCAL_API_URL}/dashboard-overview`, {
      headers: { Authorization: `Bearer ${token}`, "X-Organization-Id": organizationId },
    });
    const allowed = await overview(manager.organizationId);
    expect(allowed.status()).toBe(200);
    expect(allowed.headers()["content-type"]).toContain("application/x-ndjson");
    const sections = (await allowed.text()).trimEnd().split("\n").map(line => JSON.parse(line));
    expect(sections).toEqual([
      { workspace: expect.objectContaining({
        organization: expect.objectContaining({ id: manager.organizationId, role: "manager" }),
      }) },
      { upcoming: expect.objectContaining({ items: expect.any(Array), hasMore: expect.any(Boolean) }) },
      { expired: expect.objectContaining({ items: expect.any(Array), hasMore: expect.any(Boolean) }) },
    ]);
    const foreign = await overview(JOURNEY_ORGANIZATIONS.secondary.id);
    expect(foreign.status()).toBe(403);
    expect(await foreign.json()).toMatchObject({ code: "FORBIDDEN" });
  });

  test("switching organizations keeps each member list scoped to its query", async ({
    acceptance,
    page,
  }) => {
    const stamp = randomUUID();
    const primaryFirst = `ScopePri${stamp}`;
    const secondaryFirst = `ScopeSec${stamp}`;
    const multi = JOURNEY_FIXTURES.multiOrganization;
    const primary = JOURNEY_ORGANIZATIONS.primary;
    const secondary = JOURNEY_ORGANIZATIONS.secondary;
    let primaryMemberId = "";
    try {
      await signIn(page, multi);
      await expect(page).toHaveURL(/\/select-organization$/);
      await test.step("arrange a distinct record in the primary organization", async () => {
        await createMemberAtSite(page, primary.id, JOURNEY_SITES.primary.id, primaryFirst);
        primaryMemberId = memberIdFromDetailUrl(page.url());
      });
      await test.step("arrange a distinct record at an assigned secondary site", async () => {
        const assignments = acceptance.harness.queryRows(
          `SELECT site_id FROM app.site_assignments WHERE staff_membership_id IN (SELECT id FROM app.staff_memberships WHERE organization_id = '${secondary.id}' AND auth_user_id = '${multi.userId}')`,
        );
        expect(
          assignments.length,
          "the switched identity holds a secondary site assignment",
        ).toBeGreaterThanOrEqual(1);
        const firstAssignment = assignments[0];
        if (firstAssignment === undefined) {
          throw new Error("Expected at least one secondary site assignment");
        }
        await createMemberAtSite(
          page,
          secondary.id,
          requiredText(firstAssignment, "site_id"),
          secondaryFirst,
        );
      });
      await test.step("the primary list shows only the primary record", async () => {
        await page.goto(membersUrl(primary.id));
        await expect(
          memberRecord(page, primaryFirst),
          "the primary record is listed in its organization",
        ).toBeVisible();
        await expect(
          memberRecord(page, secondaryFirst),
          "the secondary record never leaks into the primary list",
        ).toHaveCount(0);
        await expect(
          memberRecord(page, primaryFirst).getByRole("link", { name: "View member" }),
          "list links stay scoped to the selected organization",
        ).toHaveAttribute("href", new RegExp(`organization=${primary.id}`));
      });
      await test.step("the organization switch shows only the secondary record", async () => {
        await page.goto(membersUrl(primary.id));
        await page.getByRole("button", { name: "Account menu", exact: true }).click();
        await page.getByRole("menuitem", { name: /^Switch organization/ }).click();
        await expect(page, "the switcher opens").toHaveURL(/\/select-organization/);
        await page.getByRole("link", { name: secondary.name }).click();
        await expect(page, "the secondary workspace opens").toHaveURL(
          new RegExp(`organization=${secondary.id}`),
        );
        await page.goto(membersUrl(secondary.id));
        await expect(
          memberRecord(page, secondaryFirst),
          "the secondary record is listed after the switch",
        ).toBeVisible();
        await expect(
          memberRecord(page, primaryFirst),
          "the primary record never leaks into the secondary list",
        ).toHaveCount(0);
      });
      await test.step("direct navigation, refresh and back stay scoped", async () => {
        await page.goto(memberUrl(primaryMemberId, secondary.id));
        await expect(
          page.getByText("This member is unavailable in the selected organization."),
          "a cross-organization detail read is denied",
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Edit member" }),
          "the denied detail offers no edit control",
        ).toHaveCount(0);
        await page.goto(membersUrl(secondary.id));
        await expect(
          memberRecord(page, secondaryFirst),
          "the secondary record survives a direct navigation",
        ).toBeVisible();
        await page.reload();
        await expect(
          memberRecord(page, secondaryFirst),
          "the secondary record survives a refresh",
        ).toBeVisible();
        await expect(
          memberRecord(page, primaryFirst),
          "a refresh does not leak the other record",
        ).toHaveCount(0);
        await page.goto(membersUrl(primary.id));
        await expect(
          memberRecord(page, primaryFirst),
          "the primary list still scopes to its record",
        ).toBeVisible();
        await page.goBack();
        await expect(page, "back returns to the secondary list").toHaveURL(
          new RegExp(`organization=${secondary.id}`),
        );
        await expect(
          memberRecord(page, secondaryFirst),
          "back restores the secondary record",
        ).toBeVisible();
        await expect(
          memberRecord(page, primaryFirst),
          "back does not leak the primary record",
        ).toHaveCount(0);
      });
    } finally {
      acceptance.harness.adminSql(
        `DELETE FROM app.customers WHERE organization_id = '${primary.id}' AND first_name = '${primaryFirst}';`,
      );
      acceptance.harness.adminSql(
        `DELETE FROM app.customers WHERE organization_id = '${secondary.id}' AND first_name = '${secondaryFirst}';`,
      );
    }
  });

  test("site filtering stays within the selected organization", async ({
    acceptance,
    page,
  }) => {
    const stamp = randomUUID();
    const primaryFirst = `FilterPri${stamp}`;
    const secondaryFirst = `FilterSec${stamp}`;
    const primary = JOURNEY_ORGANIZATIONS.primary;
    try {
      await signIn(page, JOURNEY_FIXTURES.owner);
      await createMemberAtSite(page, primary.id, JOURNEY_SITES.primary.id, primaryFirst);
      await createMemberAtSite(page, primary.id, JOURNEY_SITES.secondary.id, secondaryFirst);
      await test.step("the site filter offers only the organization sites", async () => {
        await page.goto(membersUrl(primary.id));
        await expect(
          page.getByRole("option", { name: JOURNEY_SITES.primary.name }),
          "the primary site is offered",
        ).toHaveCount(1);
        await expect(
          page.getByRole("option", { name: JOURNEY_SITES.secondary.name }),
          "the secondary site is offered",
        ).toHaveCount(1);
        await expect(
          page.getByRole("option", { name: JOURNEY_SITES.foreign.name }),
          "the foreign site is never offered",
        ).toHaveCount(0);
      });
      await test.step("switching the site filter swaps the visible records", async () => {
        await page.getByLabel("Site", { exact: true }).selectOption(JOURNEY_SITES.secondary.id);
        await expect(
          memberRecord(page, secondaryFirst),
          "the secondary filter shows its record",
        ).toBeVisible();
        await expect(
          memberRecord(page, primaryFirst),
          "the secondary filter hides the primary record",
        ).toHaveCount(0);
        await page.getByLabel("Site", { exact: true }).selectOption(JOURNEY_SITES.primary.id);
        await expect(
          memberRecord(page, primaryFirst),
          "the primary filter shows its record",
        ).toBeVisible();
        await expect(
          memberRecord(page, secondaryFirst),
          "the primary filter hides the secondary record",
        ).toHaveCount(0);
      });
      await test.step("a foreign site query and a foreign organization stay denied", async () => {
        await page.goto(`${membersUrl(primary.id)}&siteId=${JOURNEY_SITES.foreign.id}`);
        await expect(
          page.getByText("You do not have access to this organization or site."),
          "a foreign site filter is denied instead of displayed",
        ).toBeVisible();
        await expect(
          memberRecord(page, primaryFirst),
          "the denied foreign filter displays no record",
        ).toHaveCount(0);
        await page.goto(membersUrl(JOURNEY_ORGANIZATIONS.secondary.id));
        await expect(
          page.getByText("You do not have access to this organization or site."),
          "another tenant list is denied instead of displayed",
        ).toBeVisible();
      });
    } finally {
      acceptance.harness.adminSql(
        `DELETE FROM app.customers WHERE organization_id = '${primary.id}' AND first_name IN ('${primaryFirst}', '${secondaryFirst}');`,
      );
    }
  });

  test("a manager with zero assigned sites keeps plan reads without member controls", async ({
    acceptance,
    page,
  }) => {
    const zeroSite = JOURNEY_FIXTURES.zeroSiteManager;
    const organization = JOURNEY_ORGANIZATIONS.primary;
    const planId = randomUUID();
    const planName = `ZeroSitePlan${planId}`;
    try {
      acceptance.harness.adminSql(
        `INSERT INTO app.membership_plans (id, organization_id, name, duration_months, price) VALUES ('${planId}', '${organization.id}', '${planName}', 3, 137.25);`,
      );
      await signIn(page, zeroSite);
      await test.step("member data shows the genuine no-site state", async () => {
        await page.goto(membersUrl(organization.id));
        await expect(
          page.getByRole("heading", { name: "Members", exact: true }),
          "the members workspace still renders",
        ).toBeVisible();
        await expect(