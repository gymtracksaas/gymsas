import { identityContextOptions } from "./evidence.ts";
import { randomUUID } from "node:crypto";
import { expect, memberActionsTest as test } from "./journey-fixtures.ts";
import type { Page } from "@playwright/test";
import { captureProofScreenshot } from "../proof-screenshot.ts";
import {
  JOURNEY_FIXTURES,
  JOURNEY_ORGANIZATIONS,
  JOURNEY_SITES,
  LOCAL_API_URL,
} from "./local-harness.ts";
import {
  addMemberControl,
  expectNoAddMemberControl,
  membersUrl,
  newMemberUrl,
  signIn,
} from "./browser-steps.ts";

const FIXTURE_PASSWORD = "local-fixture-password";
const KNOWN_MEMBER_KEYS = ["members.read", "members.create", "members.update"] as const;
const OWNER_ONLY_KEYS = ["plans.create", "plans.update"] as const;

const organizationId = JOURNEY_ORGANIZATIONS.primary.id;
const primarySite = JOURNEY_SITES.primary;
const secondarySite = JOURNEY_SITES.secondary;

const apiTrackingTest = test.extend<{}, { webApiRequests: string[] }>({
  webApiRequests: [[], { scope: "worker" }],
  webApiResponseStatus: async ({ webApiRequests }, use) => {
    await use(({ method, path }) => {
      webApiRequests.push(`${method} ${path}`);
    });
  },
});

function rolesUrl(): string {
  return `/dashboard/roles?organization=${encodeURIComponent(organizationId)}`;
}

function roleDetailUrl(roleId: string): string {
  return `/dashboard/roles/${encodeURIComponent(roleId)}?organization=${encodeURIComponent(organizationId)}`;
}

function staffUrl(): string {
  return `/dashboard/staff?organization=${encodeURIComponent(organizationId)}`;
}

function staffDetailUrl(staffMembershipId: string): string {
  return `/dashboard/staff/${encodeURIComponent(staffMembershipId)}?organization=${encodeURIComponent(organizationId)}`;
}

async function signInWithPassword(page: Page, email: string, password: string): Promise<void> {
  // This journey signs in repeatedly; /login redirects an existing session.
  await page.goto("/logout");
  await signIn(page, { email }, password);
}

function idFromDetailUrl(url: string): string {
  const id = new URL(url).pathname.split("/").pop() ?? "";
  expect(id, "detail navigation exposes the created record id").toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  return id;
}

function textColumn(
  rows: Array<Record<string, unknown>>,
  column: string,
  message: string,
): string[] {
  return rows.map((row, index) => {
    const value = row[column];
    expect(typeof value, `${message} [row ${index}]`).toBe("string");
    if (typeof value !== "string") throw new Error(message);
    return value;
  });
}

function nullableTextColumn(
  rows: Array<Record<string, unknown>>,
  column: string,
  message: string,
): Array<string | null> {
  return rows.map((row, index) => {
    const value = row[column];
    expect(
      value === null || typeof value === "string",
      `${message} [row ${index}]`,
    ).toBe(true);
    if (value !== null && typeof value !== "string") throw new Error(message);
    return value;
  });
}

function singleText(
  values: string[],
  message: string,
): string {
  expect(values, message).toHaveLength(1);
  const first = values[0];
  if (first === undefined) throw new Error(message);
  return first;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type StaffRowState = {
  customRoleId: string | null;
  revision: number;
  sites: string[];
  status: string;
};

function readStaffRow(
  queryRows: (statement: string) => Array<Record<string, unknown>>,
  staffMembershipId: string,
): StaffRowState {
  const rows = queryRows(
    `SELECT custom_role_id, assignment_revision,
       CASE WHEN revoked_at IS NULL THEN 'active' ELSE 'deactivated' END AS status
     FROM app.staff_memberships WHERE id = '${staffMembershipId}'`,
  );
  expect(rows, "staff membership row is present").toHaveLength(1);
  const customRoleId = rows[0]?.["custom_role_id"];
  const revision = rows[0]?.["assignment_revision"];
  const status = rows[0]?.["status"];
  expect(
    customRoleId === null || typeof customRoleId === "string",
    "custom_role_id stays a uuid or null",
  ).toBe(true);
  expect(typeof revision, "assignment_revision stays numeric").toBe("number");
  expect(typeof status, "staff status stays text").toBe("string");
  const siteRows = queryRows(
    `SELECT site_id FROM app.site_assignments WHERE staff_membership_id = '${staffMembershipId}' AND revoked_at IS NULL ORDER BY site_id`,
  );
  if (customRoleId !== null && typeof customRoleId !== "string") throw new Error("Invalid custom role id");
  if (typeof revision !== "number" || typeof status !== "string") throw new Error("Invalid staff state");
  return {
    customRoleId,
    revision,
    sites: textColumn(siteRows, "site_id", "assigned site stays a uuid"),
    status,
  };
}

apiTrackingTest("Staff details shows the viewed account's effective site access", async ({
  page, browser, acceptance, webApiRequests,
}, testInfo) => {
  const { owner, manager, zeroSiteManager } = JOURNEY_FIXTURES;
  const ownerAssignment = `staff_membership_id = '${owner.staffMembershipId}' AND site_id = '${primarySite.id}'`;
  const siteAccess = page.locator("dl > div").filter({
    has: page.getByText("Site access", { exact: true }),
  }).locator("dd");

  const staffContext = await browser.newContext(identityContextOptions());
  try {
    const staffPage = await staffContext.newPage();
    await signIn(staffPage, manager);
    await staffPage.goto(staffDetailUrl(owner.staffMembershipId));
    await expect(staffPage.getByText("Only the gym Owner can manage staff.")).toBeVisible();
  } finally {
    await staffContext.close();
  }

  await signIn(page, owner);
  await page.goto(staffDetailUrl(manager.staffMembershipId));
  await expect(siteAccess).toHaveText(primarySite.name);
  await page.goto(staffDetailUrl(zeroSiteManager.staffMembershipId));
  await expect(siteAccess).toHaveText("No site access");

  acceptance.harness.adminSql(`UPDATE app.site_assignments SET revoked_at = now() WHERE ${ownerAssignment}`);
  try {
    await page.goto(`/dashboard?organization=${organizationId}`);
    await expect(page.getByRole("region", { name: owner.organizationName })
      .getByText(/you can act in every site of this organization/i)).toBeVisible();
    await page.goto(staffUrl());
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    await expect(page.getByText("Aucune annonce active.")).toBeVisible();
    await page.keyboard.press("Escape");
    webApiRequests.length = 0;
    await page.locator(`a[href="${staffDetailUrl(owner.staffMembershipId)}"]`).click();
    await expect(page.getByText("Owner (protected)", { exact: true })).toBeVisible();
    await expect(siteAccess).toBeInViewport();
    expect([...webApiRequests].sort()).toEqual([
      `GET /staff/${owner.staffMembershipId}`,
    ]);
    await testInfo.attach("staff-detail-api-requests", {
      body: JSON.stringify(webApiRequests),
      contentType: "application/json",
    });
    await captureProofScreenshot(page, testInfo, "owner-staff-site-access", { fullPage: false });

    await test.step("protected Owner site access is organization-wide", async () => {
      await expect(siteAccess, "Owner details shows access to every site").toHaveText("All sites · Owner");
    });
    await expect(page.getByRole("heading", { name: "Deactivate staff access" })).toHaveCount(0);
  } finally {
    acceptance.harness.adminSql(`UPDATE app.site_assignments SET revoked_at = NULL WHERE ${ownerAssignment}`);
  }
});

apiTrackingTest("Create role explains permission prerequisites in the same panel", async ({
  page, webApiRequests,
}, testInfo) => {
  const { owner, manager } = JOURNEY_FIXTURES;
  const createRoleUrl = `/dashboard/roles/new?organization=${organizationId}`;

  await signIn(page, manager);
  await page.goto(createRoleUrl);
  await expect(page.getByText("Only the gym Owner can manage roles.")).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);

  await signInWithPassword(page, owner.email, FIXTURE_PASSWORD);
  await page.goto(rolesUrl());
  await expect(page.getByRole("heading", { name: "Roles", exact: true })).toBeVisible();
  webApiRequests.length = 0;
  await page.getByRole("link", { name: "Create role" }).click();
  const dialog = page.getByRole("dialog", { name: "Create a role" });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(createRoleUrl);

  const viewMembers = dialog.getByRole("checkbox", { name: "View members", exact: true });
  const addMembers = dialog.getByRole("checkbox", { name: "Add members", exact: true });
  const permissionRow = (name: string) =>
    dialog.locator("li").filter({ has: page.getByRole("checkbox", { name, exact: true }) });
  const addMembersRow = permissionRow("Add members");
  await expect(addMembers).not.toBeChecked();
  await expect(addMembersRow).toBeVisible();
  expect(webApiRequests).toContain("GET /staff-roles/permissions");
  await testInfo.attach("create-role-api-requests", {
    body: JSON.stringify(webApiRequests),
    contentType: "application/json",
  });
  const initialRequests = [...webApiRequests];
  await captureProofScreenshot(page, testInfo, "create-role-permissions", { fullPage: false });

  await test.step("Owner reads the prerequisite next to Add members", async () => {
    await expect(addMembersRow, "Add members uses the catalog prerequisite label")
      .toContainText("Requires View members");
  });
  await expect(addMembersRow.getByText("Available", { exact: true })).toBeVisible();
  await expect(addMembersRow).not.toContainText(/members\.(create|read)/);
  await expect(addMembers).toHaveAccessibleDescription("Available Requires View members");

  await viewMembers.focus();
  await page.keyboard.press("Tab");
  await expect(addMembers).toBeFocused();
  await page.keyboard.press("Space");
  await expect(addMembers).toBeChecked();
  await expect(viewMembers).not.toBeChecked();

  const viewPlans = dialog.getByRole("checkbox", { name: "View membership plans", exact: true });
  const createPlans = dialog.getByRole("checkbox", { name: "Create membership plans", exact: true });
  const editPlans = dialog.getByRole("checkbox", { name: "Edit membership plans", exact: true });
  const viewMemberships = dialog.getByRole("checkbox", { name: "View memberships", exact: true });
  await expect(permissionRow("Create membership plans").getByText("Owner only")).toBeVisible();
  await expect(createPlans).toBeDisabled();
  await expect(editPlans).toBeDisabled();
  await expect(permissionRow("View membership plans")
    .getByText("Can be selected · Access unavailable", { exact: true })).toBeVisible();
  await viewPlans.focus();
  await page.keyboard.press("Space");
  await expect(viewPlans).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(viewMemberships).toBeFocused();

  const generatePeriods = dialog.getByRole("checkbox", { name: "Generate billing periods", exact: true });
  await generatePeriods.scrollIntoViewIfNeeded();
  await expect(viewMembers).not.toBeInViewport();
  await expect(permissionRow("Generate billing periods"))
    .toContainText("Requires View billing periods, View memberships, View members");
  await expect(page).toHaveURL(createRoleUrl);
  expect(webApiRequests).toEqual(initialRequests);
});

test.describe("Owner role and staff journeys govern member access", () => {
  test("Owner manages role changes, staff reassignment and live revocation", async ({
    page,
    browser,
    acceptance,
    request,
  }) => {
    // quarantine: #109 existing multi-step journey timeout override
    test.setTimeout(240_000);
    let roleOneId = "";
    let roleOneName = "";
    let roleTwoId = "";
    let roleTwoName = "";
    let staffId = "";
    let staffEmail = "";
    let staffAuthUserId = "";
    let staffMemberId = "";
    const createdMemberLastNames: string[] = [];
    const staffContext = await browser.newContext(identityContextOptions());
    const staffPage = await staffContext.newPage();
    try {
      await test.step("Owner creates two custom roles with distinct member grants", async () => {
        const stamp = randomUUID().slice(0, 12);
        roleOneName = `Browser role ${stamp} reader-creator`;
        roleTwoName = `Browser role ${stamp} reader-editor`;
        await test.step("Owner opens role creation", async () => {
          await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
          await page.goto(rolesUrl());
          await expect(
            page.getByRole("heading", { name: "Roles", exact: true }),
            "roles directory heading renders",
          ).toBeVisible();
          await page.getByRole("link", { name: "Create role" }).click();
          await expect(page.getByRole('dialog', { name: 'Create a role' })).toBeVisible();
          await expect(
            page.getByRole("heading", { name: "Create a role", exact: true }),
            "role creation heading renders",
          ).toBeVisible();
        });

        await test.step("member keys are offered and owner-only keys stay disabled", async () => {
          for (const key of KNOWN_MEMBER_KEYS) {
            await expect(
              page.locator(`input[name="permissions"][value="${key}"]`),
              `member permission ${key} is offered as a checkbox`,
            ).toHaveCount(1);
          }
          for (const key of OWNER_ONLY_KEYS) {
            await expect(
              page.locator(`input[name="permissions"][value="${key}"]`),
              `owner-only permission ${key} is never selectable`,
            ).toBeDisabled();
          }
        });

        await test.step("Owner creates the read and create role", async () => {
          await page.getByLabel("Role name").fill(roleOneName);
          await page.locator('input[name="permissions"][value="members.read"]').check();
          await page.locator('input[name="permissions"][value="members.create"]').check();
          await page.getByRole("button", { name: "Create role", exact: true }).click();
          await expect(
            page.getByRole("heading", { name: roleOneName, exact: true }),
            "creation redirects to the new role detail",
          ).toBeVisible({ timeout: 30_000 });
          roleOneId = idFromDetailUrl(page.url());
          const storedSection = page.getByRole("region", { name: "Stored permissions", exact: true });
          await expect(
            storedSection.getByText("members.read", { exact: true }),
            "stored read grant is listed on the new role",
          ).toBeVisible();
          await expect(
            storedSection.getByText("members.create"),
            "stored create grant is listed on the new role",
          ).toBeVisible();
        });

        await test.step("Owner creates the read and update role", async () => {
          await page.goto(rolesUrl());
          await page.getByRole("link", { name: "Create role" }).click();
          await page.getByLabel("Role name").fill(roleTwoName);
          await page.locator('input[name="permissions"][value="members.read"]').check();
          await page.locator('input[name="permissions"][value="members.update"]').check();
          await page.getByRole("button", { name: "Create role", exact: true }).click();
          await expect(
            page.getByRole("heading", { name: roleTwoName, exact: true }),
            "second creation redirects to its role detail",
          ).toBeVisible({ timeout: 30_000 });
          roleTwoId = idFromDetailUrl(page.url());
        });
      });

      await test.step("Owner creates a staff account and the credential stays in memory", async () => {
        const stamp = randomUUID().slice(0, 12);
        const displayName = `Browser Staff ${stamp}`;
        staffEmail = `browser-staff-${stamp}@example.test`;
        await test.step("Owner submits the staff creation form", async () => {
          await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
          await page.goto(staffUrl());
          await expect(
            page.getByRole("heading", { name: "Create staff account", exact: true }),
            "staff creation section renders for the Owner",
          ).toBeVisible();
          await expect(
            page.getByRole("checkbox", { name: primarySite.name, exact: true }),
            "primary site is offered with its visible label",
          ).toBeVisible();
          await expect(
            page.getByRole("checkbox", { name: secondarySite.name, exact: true }),
            "secondary site is offered with its visible label",
          ).toBeVisible();
          await page.getByLabel("Name", { exact: true }).fill(displayName);
          await page.getByLabel("Email", { exact: true }).fill(staffEmail);
          await page.getByLabel("Custom role").selectOption(roleOneId);
          await page
            .getByRole("checkbox", { name: primarySite.name, exact: true })
            .check();
          await page.getByRole("button", { name: "Create staff account" }).click();
          const createdDialog = page.getByRole("dialog", { name: "Staff account created", exact: true });
          await expect(
            createdDialog,
            "a confirmed creation opens the success popup",
          ).toBeVisible({ timeout: 30_000 });
          await expect(createdDialog, "the popup names the created person and email").toContainText(displayName);
          await expect(createdDialog, "the popup names the created person and email").toContainText(staffEmail);
          await expect(createdDialog, "the popup names the chosen role").toContainText(roleOneName);
          await expect(createdDialog, "the popup names the chosen site").toContainText(primarySite.name);
          await expect(
            createdDialog.getByText("They must sign in with the temporary password and change it within 72 hours."),
            "the popup explains the next step",
          ).toBeVisible();
          await expect(page.locator("body"), "creation never displays the credential").not.toContainText("password:");
          await createdDialog.getByRole("button", { name: "Close", exact: true }).click();
          await expect(createdDialog, "closing the popup returns to the form").toHaveCount(0);
          await expect(page.getByLabel("Name", { exact: true }), "name is cleared after closing").toHaveValue("");
          await expect(page.getByLabel("Email", { exact: true }), "email is cleared after closing").toHaveValue("");
          await expect(page.getByLabel("Custom role"), "role is cleared after closing").toHaveValue("");
          await expect(
            page.getByRole("checkbox", { name: primarySite.name, exact: true }),
            "sites are cleared after closing",
          ).not.toBeChecked();
          await expect(
            page.getByText("A temporary credential is sent through the approved delivery flow"),
            "delivery note stays visible instead of the credential",
          ).toBeVisible();
        });

        await test.step("credential is captured only in memory", async () => {
          await expect
            .poll(
              async () =>
                acceptance.mail
                  .messages()
                  .filter((message) => message.to.includes(staffEmail)).length,
              { message: "temporary credential mail reaches the in-memory sink" },
            )
            .toBe(1);
          const delivered = acceptance.mail.messages().find((message) =>
            message.to.includes(staffEmail),
          );
          expect(delivered, "delivery exists for the new address").toBeDefined();
          if (delivered === undefined) throw new Error("delivery is missing for the new address");
          expect(delivered.subject.length, "delivery carries a subject").toBeGreaterThan(0);
          const temporaryPassword = acceptance.mail.credentialFor(staffEmail);
          expect(temporaryPassword.length, "delivered credential is non-empty").toBeGreaterThan(0);

          const created = acceptance.harness.queryRows(
            `SELECT m.id, m.auth_user_id FROM app.staff_memberships m JOIN app.staff_roles r ON r.id = m.custom_role_id WHERE r.name = '${roleOneName}' AND m.organization_id = '${organizationId}'`,
          );
          staffId = singleText(
            textColumn(created, "id", "staff membership id stays a uuid"),
            "created membership is found by its unique role",
          );
          staffAuthUserId = singleText(
            textColumn(created, "auth_user_id", "staff auth user stays a uuid"),
            "created auth user is found by its unique role",
          );
          const state = readStaffRow(acceptance.harness.queryRows, staffId);
          expect(state.customRoleId, "staff starts on the reader-creator role").toBe(roleOneId);
          expect(state.sites, "staff starts with primary site access only").toEqual([
            primarySite.id,
          ]);
          expect(state.status, "staff starts active").toBe("active");

          const freshPage = staffPage;
          await signInWithPassword(freshPage, staffEmail, temporaryPassword);
          await expect(
            freshPage.getByRole("heading", { name: "Credential onboarding", exact: true }),
            "first sign-in requires the password change",
          ).toBeVisible({ timeout: 30_000 });
          const changedPassword = `Changed-${randomUUID().slice(0, 12)}-pass!`;
          await freshPage.getByLabel("Current temporary password").fill(temporaryPassword);
          await freshPage.getByLabel("New password", { exact: true }).fill(changedPassword);
          await freshPage.getByLabel("Confirm new password").fill(changedPassword);
          await freshPage.getByRole("button", { name: "Change password" }).click();
          await expect(
            freshPage.getByText("Password changed. Sign in again with your new password."),
            "password change confirms",
          ).toBeVisible({ timeout: 30_000 });
          const gates = acceptance.harness.queryRows(`SELECT floor(extract(epoch FROM invalid_before)) AS cutoff FROM private.credential_gates WHERE auth_user_id = '${staffAuthUserId}'`);
          expect(gates, "the staff identity has one credential cutoff").toHaveLength(1);
          const cutoff = Number(gates[0]?.cutoff);
          expect(Number.isFinite(cutoff), "the stored cutoff is a timestamp").toBe(true);
          await expect.poll(() => Math.floor(Date.now() / 1000), {
            message: "the replacement session is issued after the password-change second",
          }).toBeGreaterThan(cutoff);
          await freshPage.getByRole("link", { name: "Go to sign in" }).click();
          await signInWithPassword(freshPage, staffEmail, changedPassword);
        });

        const activeStaffPage = staffPage;
        await test.step("staff sees the read and create controls of the co-grant", async () => {
          await activeStaffPage.goto(membersUrl(organizationId));
          await expect(
            addMemberControl(activeStaffPage),
            "read plus create co-grant offers the Add member control",
          ).toBeVisible();
        });
      });

      await test.step("staff creates a member while the Owner seeds a distinct second-site record", async () => {
        const activeStaffPage = staffPage;
        const stamp = randomUUID().slice(0, 12);
        const staffFirst = `StaffMade${stamp}`;
        const ownerFirst = `OwnerMade${stamp}`;
        createdMemberLastNames.push(stamp);
        await test.step("staff creates a member at the granted site", async () => {
          await addMemberControl(activeStaffPage).click();
          const dialog = activeStaffPage.getByRole("dialog", { name: "Add member" });
          await dialog.getByLabel("Site", { exact: true }).selectOption(primarySite.id);
          await dialog.getByLabel("First name", { exact: true }).fill(staffFirst);
          await dialog.getByLabel("Last name", { exact: true }).fill(stamp);
          await dialog.getByRole("button", { name: "Create member" }).click();
          await expect(activeStaffPage, "creation redirects to the new member detail").toHaveURL(
            /\/dashboard\/members\/[0-9a-f-]{36}/,
            { timeout: 30_000 },
          );
          staffMemberId = idFromDetailUrl(activeStaffPage.url());
          await expect(
            activeStaffPage.getByRole("definition").filter({ hasText: staffFirst }),
            "created member detail shows the staff-made record",
          ).toBeVisible();
        });

        await test.step("staff without the update grant is offered no edit control", async () => {
          await expect(
            activeStaffPage.getByRole("link", { name: "Edit member" }),
            "update grant missing so no edit control appears",
          ).toHaveCount(0);
        });

        await test.step("Owner creates a distinct member at the secondary site", async () => {
          await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
          await page.goto(membersUrl(organizationId));
          await addMemberControl(page).click();
          const dialog = page.getByRole("dialog", { name: "Add member" });
          await dialog.getByLabel("Site", { exact: true }).selectOption(secondarySite.id);
          await dialog.getByLabel("First name", { exact: true }).fill(ownerFirst);
          await dialog.getByLabel("Last name", { exact: true }).fill(stamp);
          await dialog.getByRole("button", { name: "Create member" }).click();
          await expect(page, "owner creation redirects to its member detail").toHaveURL(
            /\/dashboard\/members\/[0-9a-f-]{36}/,
            { timeout: 30_000 },
          );
        });
      });

      await test.step("Owner previews, cancels and confirms a role permission change", async () => {
        const queryRows = acceptance.harness.queryRows;
        const storedKeys = (): string[] =>
          textColumn(
            queryRows(
              `SELECT permission_key FROM app.staff_role_permissions WHERE staff_role_id = '${roleOneId}' ORDER BY permission_key`,
            ),
            "permission_key",
            "stored permission stays text",
          );
        await test.step("Owner opens the role edit surface", async () => {
          await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
          await page.goto(roleDetailUrl(roleOneId));
          await expect(
            page.getByRole("heading", { name: "Edit permissions", exact: true }),
            "edit surface renders on the role detail",
          ).toBeVisible();
          expect(storedKeys(), "role starts with read and create only").toEqual([
            "members.create",
            "members.read",
          ]);
        });

        await test.step("preview shows the added grant and the affected staff count", async () => {
          const membersGroup = page.getByRole("group", { name: "Members", exact: true });
          await membersGroup.getByRole("checkbox", { name: "Edit members" }).check();
          await page.getByRole("button", { name: "Preview change" }).click();
          await expect(
            page.getByRole("heading", { name: "Preview · 1 affected employees" }),
            "preview reports the single affected employee",
          ).toBeVisible({ timeout: 30_000 });
          await expect(
            page.getByRole("heading", { name: "Added permissions" }),
            "added section renders",
          ).toBeVisible();
          await expect(
            page.getByText("members.update"),
            "added update grant is named in the preview",
          ).toBeVisible();
          await expect(
            page.getByRole("heading", { name: "Removed permissions" }),
            "removed section renders",
          ).toBeVisible();
          await expect(
            page.getByText(`Staff membership ${staffId}`, { exact: false }),
            "preview names the affected staff membership",
          ).toBeVisible();
        });

        await test.step("changing the selection clears the stale preview", async () => {
          const membersGroup = page.getByRole("group", { name: "Members", exact: true });
          await membersGroup.getByRole("checkbox", { name: "Edit members" }).uncheck();
          await expect(
            page.getByRole("button", { name: "Confirm permission change" }),
            "stale preview is discarded when the selection changes",
          ).toHaveCount(0);
        });

        await test.step("cancel leaves the stored definition untouched", async () => {
          const membersGroup = page.getByRole("group", { name: "Members", exact: true });
          await membersGroup.getByRole("checkbox", { name: "Edit members" }).check();
          await page.getByRole("button", { name: "Preview change" }).click();
          await expect(
            page.getByRole("heading", { name: "Preview · 1 affected employees" }),
            "second preview renders before cancel",
          ).toBeVisible({ timeout: 30_000 });
          await page.getByRole("button", { name: "Cancel", exact: true }).click();
          await expect(
            page.getByRole("button", { name: "Confirm permission change" }),
            "cancel discards the preview",
          ).toHaveCount(0);
          expect(storedKeys(), "cancel mutates no stored permission").toEqual([
            "members.create",
            "members.read",
          ]);
        });

        await test.step("confirm persists the added grant", async () => {
          const membersGroup = page.getByRole("group", { name: "Members", exact: true });
          await membersGroup.getByRole("checkbox", { name: "Edit members" }).check();
          await page.getByRole("button", { name: "Preview change" }).click();
          await expect(
            page.getByRole("heading", { name: "Preview · 1 affected employees" }),
            "third preview renders before confirm",
          ).toBeVisible({ timeout: 30_000 });
          await page.getByRole("button", { name: "Confirm permission change" }).click();
          await expect(
            page.getByText("Permissions updated."),
            "confirmation acknowledges the persisted change",
          ).toBeVisible({ timeout: 30_000 });
          expect(storedKeys(), "confirmed grant is stored").toEqual([
            "members.create",
            "members.read",
            "members.update",
          ]);
          const storedSection = page.getByRole("region", { name: "Stored permissions", exact: true });
          await expect(
            storedSection.getByText("members.update"),
            "stored section lists the confirmed grant",
          ).toBeVisible();
          await staffPage.reload();
          await expect(
            staffPage.getByRole("link", { name: "Edit member" }),
            "the existing staff session receives the new update grant on its next read",
          ).toBeVisible();
        });
      });

      await test.step("Owner previews, cancels and confirms a staff reassignment", async () => {
        const queryRows = acceptance.harness.queryRows;
        await test.step("Owner opens the staff assignment surface", async () => {
          await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
          await page.goto(staffDetailUrl(staffId));
          await expect(
            page.getByRole("heading", { name: "Change role and site access" }),
            "reassignment surface renders for active custom staff",
          ).toBeVisible();
        });

        const before = readStaffRow(queryRows, staffId);
        expect(before.customRoleId, "reassignment starts from the first role").toBe(roleOneId);

        await test.step("preview summarizes the exact role and site change", async () => {
          await page.getByLabel("Replacement custom role").selectOption(roleTwoId);
          await page.getByRole("checkbox", { name: primarySite.name, exact: true }).uncheck();
          await page.getByRole("checkbox", { name: secondarySite.name, exact: true }).check();
          await page.getByRole("button", { name: "Preview exact change" }).click();
          await expect(
            page.getByRole("dialog", { name: /^Change access for .+\?$/ }),
            "preview opens the access review dialog",
          ).toBeVisible({ timeout: 30_000 });
          await expect(
            page.getByRole("dialog").getByText(
              new RegExp(
                `${escapeRegExp(roleOneName)}.*changes to.*${escapeRegExp(roleTwoName)}`,
              ),
            ),
            "preview names the current and proposed roles",
          ).toBeVisible();
          await expect(
            page.getByRole("dialog").locator("div", { has: page.getByText("Sites added", { exact: true }) }).last().getByText(secondarySite.name, { exact: true }),
            "preview names the added site",
          ).toBeVisible();
          await expect(
            page.getByRole("dialog").locator("div", { has: page.getByText("Sites removed", { exact: true }) }).last().getByText(primarySite.name, { exact: true }),
            "preview names the removed site",
          ).toBeVisible();
          await expect(
            page.getByRole("dialog").getByText("Can now", { exact: true }),
            "the earlier role edit already grants update, so no additional grant is added",
          ).toHaveCount(0);
          await expect(
            page.getByRole("dialog").getByText(/Proposal|expires/),
            "the review shows no proposal ID or UTC expiry",
          ).toHaveCount(0);
          await expect(
            page.getByRole("dialog").getByText("members.create", { exact: false }),
            "the review shows readable permission names, not codes",
          ).toHaveCount(0);
          await expect(
            page.getByRole("dialog").locator("div", { has: page.getByText("Can no longer", { exact: true }) }).last().getByRole("listitem"),
            "preview names the effective removed grant with a readable name",
          ).toBeVisible();
        });

        await test.step("cancel leaves role, sites and revision untouched", async () => {
          await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
          await expect(
            page.getByRole("dialog"),
            "cancel discards the assignment preview",
          ).toHaveCount(0);
          const cancelled = readStaffRow(queryRows, staffId);
          expect(cancelled, "cancel mutates no assignment field").toEqual(before);
        });

        await test.step("confirm applies role, sites and revision atomically", async () => {
          await page.getByRole("button", { name: "Preview exact change" }).click();
          await expect(
            page.getByRole("dialog", { name: /^Change access for .+\?$/ }),
            "second preview renders before confirm",
          ).toBeVisible({ timeout: 30_000 });
          await page.getByRole("dialog").getByRole("button", { name: "Confirm change", exact: true }).click();
          await expect(
            page.getByRole("dialog", { name: "Access updated", exact: true }),
            "confirmation acknowledges the applied change",
          ).toBeVisible({ timeout: 30_000 });
          await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
          await expect(
            page.getByRole("status").filter({ hasText: "Access updated" }),
            "the page keeps a clear success after the dialog closes",
          ).toBeVisible({ timeout: 30_000 });
          await expect(page.locator("dd").getByText(`Custom role: ${roleTwoName}`, { exact: true })).toBeVisible();
          const after = readStaffRow(queryRows, staffId);
          expect(after.customRoleId, "confirmed role is stored").toBe(roleTwoId);
          expect(after.sites, "confirmed sites replace the full set").toEqual([secondarySite.id]);
          expect(after.revision, "revision advances exactly once").toBe(before.revision + 1);
        });
      });

      await test.step("revoked site reads and writes stay denied in the live session", async () => {
        const activeStaffPage = staffPage;
        const staffToken = acceptance.auth.tokenFor({
          userId: staffAuthUserId,
          email: staffEmail,
        });
        const headers = {
          "x-organization-id": organizationId,
          authorization: `Bearer ${staffToken}`,
        };
        await test.step("staff list shows only the still-granted site record", async () => {
          await activeStaffPage.goto(membersUrl(organizationId));
          const secondaryRows = activeStaffPage
            .getByRole("listitem")
            .filter({ hasText: "OwnerMade" });
          await expect(secondaryRows, "secondary-site record stays readable").toHaveCount(1);
          const primaryRows = activeStaffPage.getByRole("listitem").filter({ hasText: "StaffMade" });
          await expect(primaryRows, "revoked-site record is no longer listed").toHaveCount(0);
          await expectNoAddMemberControl(activeStaffPage);
        });

        await test.step("creation surface reports the missing grant", async () => {
          await activeStaffPage.goto(newMemberUrl(organizationId));
          await expect(
            activeStaffPage.getByText("Member creation is unavailable"),
            "direct creation navigation is refused without the create grant",
          ).toBeVisible();
          await expect(
            activeStaffPage.getByRole("button", { name: "Create member" }),
            "no creation submit is offered",
          ).toHaveCount(0);
        });

        await test.step("update grant still applies at the granted site", async () => {
          await activeStaffPage.goto(membersUrl(organizationId));
          const detailLinks = activeStaffPage
            .getByRole("listitem")
            .filter({ hasText: "OwnerMade" })
            .getByRole("link", { name: "View member" });
          await expect(detailLinks, "granted record opens").toHaveCount(1);
          await detailLinks.click();
          await expect(
            activeStaffPage.getByRole("link", { name: "Edit member" }),
            "update grant offers the edit control at the granted site",
          ).toBeVisible();
        });

        await test.step("independent API proof denies the revoked-site write", async () => {
          const deniedId = randomUUID();
          const beforeMembers = acceptance.harness.queryRows(
            `SELECT id, first_name, last_name, updated_at FROM app.customers WHERE id = '${staffMemberId}' AND organization_id = '${organizationId}'`,
          );
          expect(beforeMembers, "the revoked-site row exists before the denied write").toHaveLength(1);
          const response = await request.patch(`${LOCAL_API_URL}/members/${staffMemberId}`, {
            headers,
            data: { firstName: `Denied${deniedId}` },
          });
          expect(response.status(), "the update grant cannot reach a member at the revoked site").toBe(404);
          const body: unknown = await response.json();
          expect(body, "the revoked-site write is hidden by the member scope boundary").toMatchObject({
            statusCode: 404,
            code: "NOT_FOUND",
          });
          const afterMembers = acceptance.harness.queryRows(
            `SELECT id, first_name, last_name, updated_at FROM app.customers WHERE id = '${staffMemberId}' AND organization_id = '${organizationId}'`,
          );
          expect(
            afterMembers,
            "denied write preserves the member at the revoked site",
          ).toEqual(beforeMembers);
          const membership = readStaffRow(acceptance.harness.queryRows, staffId);
          expect(membership.customRoleId, "denied write changes no role").toBe(roleTwoId);
          expect(membership.sites, "denied write changes no site").toEqual([secondarySite.id]);
        });
      });

      await test.step("Owner deactivates the staff account through the real confirmation", async () => {
        const activeStaffPage = staffPage;
        const queryRows = acceptance.harness.queryRows;
        await test.step("Owner opens the deactivation surface", async () => {
          await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
          await page.goto(staffDetailUrl(staffId));
          await expect(
            page.getByRole("heading", { name: "Deactivate staff access" }),
            "deactivation surface renders for active staff",
          ).toBeVisible();
          const before = readStaffRow(queryRows, staffId);
          expect(before.status, "staff access is active before deactivation is offered").toBe("active");
          await page.getByRole("button", { name: "Deactivate staff" }).click();
          await expect(
            page.getByText("Deactivating revokes this account's access to this gym"),
            "confirmation explains the immediate revocation",
          ).toBeVisible();
        });

        await test.step("cancel keeps the account active", async () => {
          await page.getByRole("button", { name: "Cancel", exact: true }).click();
          await expect(
            page.getByRole("button", { name: "Confirm deactivation" }),
            "cancel leaves the confirmation state",
          ).toHaveCount(0);
          const rows = queryRows(
            `SELECT CASE WHEN revoked_at IS NULL THEN 'active' ELSE 'deactivated' END AS status
             FROM app.staff_memberships WHERE id = '${staffId}'`,
          );
          expect(
            singleText(textColumn(rows, "status", "status stays text"), "cancel keeps one row"),
            "cancel keeps the account active",
          ).toBe("active");
        });

        await test.step("confirm revokes the account", async () => {
          await page.getByRole("button", { name: "Deactivate staff" }).click();
          await page.getByRole("button", { name: "Confirm deactivation" }).click();
          await expect(
            page.getByRole("main").getByRole("status").filter({ hasText: "This staff account is deactivated." }),
            "deactivation confirms the revocation",
          ).toHaveText("This staff account is deactivated. Its access to this gym is revoked immediately, including with an access token that is still valid. Its sign-in and any other gym membership are unchanged. Reactivation is not available in this release.", { timeout: 30_000 });
          const rows = queryRows(
            `SELECT CASE WHEN revoked_at IS NULL THEN 'active' ELSE 'deactivated' END AS status, revoked_at
             FROM app.staff_memberships WHERE id = '${staffId}'`,
          );
          expect(
            singleText(textColumn(rows, "status", "status stays text"), "confirm keeps one row"),
            "account is stored deactivated",
          ).toBe("deactivated");
          expect(
            nullableTextColumn(rows, "revoked_at", "revocation time stays a timestamp")[0],
            "deactivation records revoked_at",
          ).not.toBeNull();
          await expect(
            page.getByRole("definition").filter({ hasText: /^Revoked$/ }),
            "detail shows the terminal state",
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Deactivate staff" }),
            "terminal state offers no second deactivation",
          ).toHaveCount(0);
        });

        await test.step("existing staff session loses member access", async () => {
          await activeStaffPage.goto(membersUrl(organizationId));
          await expect(
            activeStaffPage,
            "deactivated session remains on the selected members route",
          ).toHaveURL(membersUrl(organizationId));
          await expect(
            activeStaffPage.getByRole("heading", {
              name: "Members are unavailable",
              level: 1,
            }),
            "revoked staff sees the members access failure state",
          ).toBeVisible();
          await expect(
            activeStaffPage.getByText(
              "You do not have access to this organization or site.",
              { exact: true },
            ),
            "the page identifies the missing organization access",
          ).toBeVisible();
          await expect(
            activeStaffPage.getByRole("link", { name: "View member" }),
            "access failure offers no member record",
          ).toHaveCount(0);
          await expectNoAddMemberControl(activeStaffPage);
          const staffToken = acceptance.auth.tokenFor({
            userId: staffAuthUserId,
            email: staffEmail,
          });
          const denied = await request.get(`${LOCAL_API_URL}/members`, {
            headers: {
              "x-organization-id": organizationId,
              authorization: `Bearer ${staffToken}`,
            },
          });
          expect(denied.status(), "deactivated identity is denied").toBe(403);
          const body: unknown = await denied.json();
          expect(body, "deactivation denies the live identity with the expected error code").toMatchObject({
            statusCode: 403,
            code: "FORBIDDEN",
          });
        });
      });
    } finally {
      await staffContext.close();
      if (createdMemberLastNames.length > 0) {
        const values = createdMemberLastNames.map((name) => `'${name}'`).join(", ");
        acceptance.harness.adminSql(
          `DELETE FROM app.customers WHERE organization_id = '${organizationId}' AND last_name IN (${values})`,
        );
      }
    }
  });

  test("protected Owner offers no deactivation", async ({
    page,
    acceptance,
  }) => {
    await test.step("Owner detail never offers deactivation", async () => {
      const rows = acceptance.harness.queryRows(
        `SELECT id FROM app.staff_memberships WHERE auth_user_id = '${JOURNEY_FIXTURES.owner.userId}' AND organization_id = '${organizationId}' AND revoked_at IS NULL AND role = 'owner'`,
      );
      const ownerMembershipId = singleText(
        textColumn(rows, "id", "owner membership stays a uuid"),
        "owner membership is found",
      );
      await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
      await page.goto(staffDetailUrl(ownerMembershipId));
      await expect(
        page.getByText("Owner (protected)", { exact: true }),
        "owner row is marked protected",
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Deactivate staff" }),
        "protected owner is offered no deactivation",
      ).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Deactivate staff access" }),
        "no deactivation section renders for the owner",
      ).toHaveCount(0);
    });


  });

  test("Create staff account asks before leaving unsaved entries and clears after creation", async ({ page }) => {
    const stamp = randomUUID().slice(0, 8);
    const staffEmail = `unsaved-staff-${stamp}@example.test`;
    const openMenuIfMobile = async () => {
      const toggle = page.getByRole("button", { name: "Open navigation" });
      if (await toggle.isVisible()) {
        await toggle.click();
        await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
      }
    };
    const clickMenuLink = async (name: string) => {
      await openMenuIfMobile();
      const drawer = page.getByRole("dialog", { name: "Navigation" });
      const nav = (await drawer.isVisible()) ? drawer : page.getByRole("complementary", { name: "Workspace sidebar" });
      await nav.getByRole("link", { name, exact: true }).click();
    };

    await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
    await page.goto(staffUrl());
    await expect(page.getByLabel("Name", { exact: true })).toBeVisible();

    await clickMenuLink("Members");
    await expect(page).toHaveURL(membersUrl(organizationId));

    await page.goto(staffUrl());
    await page.getByLabel("Name", { exact: true }).fill("Karim Draft");
    await clickMenuLink("Staff");
    const discardDialog = page.getByRole("alertdialog", { name: "Discard your changes?" });
    await expect(discardDialog).toHaveCount(0);
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Karim Draft");

    await clickMenuLink("Members");
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole("button", { name: "Keep editing" }).click();
    await expect(discardDialog).toHaveCount(0);
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Karim Draft");

    await page.getByLabel("Email", { exact: true }).fill(staffEmail);
    const roleSelect = page.locator('select[name="customRoleId"]');
    await expect(roleSelect.locator("option:not([disabled])")).not.toHaveCount(0, { timeout: 15_000 });
    const firstRole = await roleSelect.locator("option:not([disabled]):not([value='cashier'])").first().getAttribute("value");
    expect(firstRole).toBeTruthy();
    await roleSelect.selectOption(firstRole!);
    await page.getByLabel(primarySite.name, { exact: true }).check();
    await page.getByRole("button", { name: "Create staff account", exact: true }).click();
    const createdDialog = page.getByRole("dialog", { name: "Staff account created" });
    await expect(createdDialog).toBeVisible({ timeout: 30_000 });
    await createdDialog.getByRole("button", { name: "Create another" }).click();
    await expect(createdDialog).toHaveCount(0);

    await clickMenuLink("Members");
    await expect(discardDialog).toHaveCount(0);
    await expect(page).toHaveURL(membersUrl(organizationId));
  });

  test("Create staff account warns on reload for entries typed after a confirmed Cancel discard", async ({ page }) => {
    await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
    await page.goto(staffUrl());
    const name = page.getByLabel("Name", { exact: true });
    await expect(name).toBeVisible();
    await name.fill("First Draft");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    const discardDialog = page.getByRole("alertdialog", { name: "Discard your changes?" });
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(discardDialog).toHaveCount(0);
    await expect(name).toHaveValue("");

    let cleanUnload = 0;
    const countUnload = async (dialog: import("@playwright/test").Dialog) => {
      if (dialog.type() === "beforeunload") {
        cleanUnload++;
        await dialog.accept();
      }
    };
    page.on("dialog", countUnload);
    await page.reload();
    await expect(name).toBeVisible();
    expect(cleanUnload, "a clean form after discard triggers no beforeunload warning").toBe(0);
    page.off("dialog", countUnload);

    await name.fill("First Draft");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(discardDialog).toHaveCount(0);
    await expect(name).toHaveValue("");

    await name.fill("Second Draft");
    let warning: import("@playwright/test").Dialog | null = null;
    const captureWarning = (dialog: import("@playwright/test").Dialog) => {
      if (dialog.type() === "beforeunload" && !warning) warning = dialog;
    };
    page.on("dialog", captureWarning);
    await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
    await expect.poll(() => warning !== null, { message: "reload warns after typing again following a confirmed Cancel discard", timeout: 10_000 }).toBe(true);
    page.off("dialog", captureWarning);
    await warning!.dismiss();
    await expect(name).toHaveValue("Second Draft");
  });

  test("Create staff account asks before a View staff link leaves unsaved entries", async ({ page }) => {
    await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
    await page.goto(staffUrl());
    const name = page.getByLabel("Name", { exact: true });
    await expect(name).toBeVisible();
    const viewStaff = page.getByRole("link", { name: "View staff" }).first();
    await expect(viewStaff).toBeVisible();
    const detailHref = await viewStaff.getAttribute("href");
    expect(detailHref).toBeTruthy();

    await viewStaff.click();
    await expect(page).toHaveURL(new URL(detailHref!, page.url()).href);

    await page.goto(staffUrl());
    await name.fill("View Staff Draft");
    await page.getByRole("link", { name: "View staff" }).first().click();
    const discardDialog = page.getByRole("alertdialog", { name: "Discard your changes?" });
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole("button", { name: "Keep editing" }).click();
    await expect(discardDialog).toHaveCount(0);
    await expect(page).toHaveURL(staffUrl());
    await expect(name).toHaveValue("View Staff Draft");

    await page.getByRole("link", { name: "View staff" }).first().click();
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(page).toHaveURL(new URL(detailHref!, page.url()).href);
  });
});
