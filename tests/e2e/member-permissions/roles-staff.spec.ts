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
    has: page.getByText("Accès aux sites", { exact: true }),
  }).locator("dd");

  const staffContext = await browser.newContext(identityContextOptions());
  try {
    const staffPage = await staffContext.newPage();
    await signIn(staffPage, manager);
    await staffPage.goto(staffDetailUrl(owner.staffMembershipId));
    await expect(staffPage.getByText("Votre rôle ne donne pas accès à la page Équipe.")).toBeVisible();
  } finally {
    await staffContext.close();
  }

  await signIn(page, owner);
  await page.goto(staffDetailUrl(manager.staffMembershipId));
  await expect(siteAccess).toHaveText(primarySite.name);
  await page.goto(staffDetailUrl(zeroSiteManager.staffMembershipId));
  await expect(siteAccess).toHaveText("Aucun accès à un site");

  acceptance.harness.adminSql(`UPDATE app.site_assignments SET revoked_at = now() WHERE ${ownerAssignment}`);
  try {
    await page.goto(`/dashboard?organization=${organizationId}`);
    await expect(page.getByRole("region", { name: owner.organizationName })
      .getByText(/vous pouvez agir sur tous les sites/i)).toBeVisible();
    await page.goto(staffUrl());
    await page.getByRole("button", { name: "Notifications", exact: true }).click();
    await expect(page.getByText("Aucune notification.")).toBeVisible();
    await page.keyboard.press("Escape");
    webApiRequests.length = 0;
    await expect(page.locator(`a[href="${staffDetailUrl(owner.staffMembershipId)}"]`), "the Owner is not in the team list").toHaveCount(0);
    await page.goto(staffDetailUrl(owner.staffMembershipId));
    await expect(page.getByText("Propriétaire (protégé)", { exact: true })).toBeVisible();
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
      await expect(siteAccess, "Owner details shows access to every site").toHaveText("Tous les sites · Propriétaire");
    });
    await expect(page.getByRole("heading", { name: "Désactiver l’accès" })).toHaveCount(0);
  } finally {
    acceptance.harness.adminSql(`UPDATE app.site_assignments SET revoked_at = NULL WHERE ${ownerAssignment}`);
  }
});

apiTrackingTest("Role creation explains permission prerequisites in the same panel", async ({
  page, webApiRequests,
}, testInfo) => {
  const { owner, manager } = JOURNEY_FIXTURES;
  const createRoleUrl = `/dashboard/roles/new?organization=${organizationId}`;

  await signIn(page, manager);
  await page.goto(createRoleUrl);
  await expect(page.getByText("Votre rôle ne donne pas accès à la page Rôles.")).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);

  await signInWithPassword(page, owner.email, FIXTURE_PASSWORD);
  await page.goto(rolesUrl());
  await expect(page.getByRole("heading", { name: "Rôles", exact: true })).toBeVisible();
  webApiRequests.length = 0;
  await page.getByRole("link", { name: "Créer un rôle" }).click();
  const dialog = page.getByRole("dialog", { name: "Créer un rôle" });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(createRoleUrl);

  const viewMembers = dialog.getByRole("checkbox", { name: "Voir les membres", exact: true });
  const addMembers = dialog.getByRole("checkbox", { name: "Ajouter des membres", exact: true });
  const permissionRow = (name: string) =>
    dialog.locator("li").filter({ has: page.getByRole("checkbox", { name, exact: true }) });
  const addMembersRow = permissionRow("Ajouter des membres");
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
      .toContainText("Nécessite : Voir les membres");
  });
  await expect(addMembersRow.getByText("Disponible", { exact: true })).toBeVisible();
  await expect(addMembersRow).not.toContainText(/members\.(create|read)/);
  await expect(addMembers).toHaveAccessibleDescription("Inscrire un nouveau membre sur un site attribué. Disponible Nécessite : Voir les membres");

  await viewMembers.focus();
  await page.keyboard.press("Tab");
  await expect(addMembers).toBeFocused();
  await page.keyboard.press("Space");
  await expect(addMembers).toBeChecked();
  await expect(viewMembers).not.toBeChecked();

  const viewPlans = dialog.getByRole("checkbox", { name: "Voir les formules", exact: true });
  const createPlans = dialog.getByRole("checkbox", { name: "Créer des formules", exact: true });
  const editPlans = dialog.getByRole("checkbox", { name: "Modifier les formules", exact: true });
  const viewMemberships = dialog.getByRole("checkbox", { name: "Voir les abonnements", exact: true });
  await expect(permissionRow("Créer des formules").getByText("Réservée au propriétaire")).toBeVisible();
  await expect(createPlans).toBeDisabled();
  await expect(editPlans).toBeDisabled();
  await expect(permissionRow("Voir les formules")
    .getByText("Peut être choisie · Accès indisponible", { exact: true })).toBeVisible();
  await viewPlans.focus();
  await page.keyboard.press("Space");
  await expect(viewPlans).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(viewMemberships).toBeFocused();

  const generatePeriods = dialog.getByRole("checkbox", { name: "Créer des périodes de règlement", exact: true });
  await generatePeriods.scrollIntoViewIfNeeded();
  await expect(viewMembers).not.toBeInViewport();
  await expect(permissionRow("Créer des périodes de règlement"))
    .toContainText("Nécessite : Voir les périodes de règlement, Voir les abonnements, Voir les membres");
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
    const createdMemberFullNames: string[] = [];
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
            page.getByRole("heading", { name: "Rôles", exact: true }),
            "roles directory heading renders",
          ).toBeVisible();
          await page.getByRole("link", { name: "Créer un rôle" }).click();
          await expect(page.getByRole('dialog', { name: 'Créer un rôle' })).toBeVisible();
          await expect(
            page.getByRole("heading", { name: "Créer un rôle", exact: true }),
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
          await page.getByLabel("Nom du rôle").fill(roleOneName);
          await page.locator('input[name="permissions"][value="members.read"]').check();
          await page.locator('input[name="permissions"][value="members.create"]').check();
          await page.getByRole("button", { name: "Créer le rôle", exact: true }).click();
          await page.getByRole("dialog", { name: "Rôle créé" }).getByRole("link", { name: "Voir le rôle" }).click();
          await expect(
            page.getByRole("heading", { name: roleOneName, exact: true }),
            "confirmation opens the new role detail",
          ).toBeVisible({ timeout: 30_000 });
          roleOneId = idFromDetailUrl(page.url());
          const storedSection = page.getByRole("region", { name: "Autorisations", exact: true });
          await expect(
            storedSection.getByText("Voir les membres", { exact: true }),
            "stored read grant is listed on the new role",
          ).toBeVisible();
          await expect(
            storedSection.getByText("Ajouter des membres", { exact: true }),
            "stored create grant is listed on the new role",
          ).toBeVisible();
          await expect(
            page.getByRole("main").getByText(new RegExp(`${roleOneId}|members\\.(?:read|create)|catalogue|aucune personne`, "i")),
            "the role page shows no identifier, key, version or claim about its staff",
          ).toHaveCount(0);
        });

        await test.step("Owner creates the read and update role", async () => {
          await page.goto(rolesUrl());
          await page.getByRole("link", { name: "Créer un rôle" }).click();
          await page.getByLabel("Nom du rôle").fill(roleTwoName);
          await page.locator('input[name="permissions"][value="members.read"]').check();
          await page.locator('input[name="permissions"][value="members.update"]').check();
          await page.getByRole("button", { name: "Créer le rôle", exact: true }).click();
          await page.getByRole("dialog", { name: "Rôle créé" }).getByRole("link", { name: "Voir le rôle" }).click();
          await expect(
            page.getByRole("heading", { name: roleTwoName, exact: true }),
            "second confirmation opens its role detail",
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
          await expect(page.getByLabel("Nom", { exact: true }), "the page has no permanent form").toHaveCount(0);
          const addStaff = page.getByRole("button", { name: "Ajouter une personne", exact: true });
          await addStaff.click();
          await expect(
            page.getByRole("dialog", { name: "Ajouter une personne", exact: true }),
            "the creation form opens in a dialog",
          ).toBeVisible();
          await expect(
            page.getByRole("checkbox", { name: primarySite.name, exact: true }),
            "primary site is offered with its visible label",
          ).toBeVisible();
          await expect(
            page.getByRole("checkbox", { name: secondarySite.name, exact: true }),
            "secondary site is offered with its visible label",
          ).toBeVisible();
          await page.getByLabel("Nom", { exact: true }).fill(displayName);
          await page.getByLabel("E-mail", { exact: true }).fill(staffEmail);
          await page.getByLabel("Rôle personnalisé").selectOption(roleOneId);
          await page
            .getByRole("checkbox", { name: primarySite.name, exact: true })
            .check();
          await page.getByRole("button", { name: "Créer le compte" }).click();
          const createdDialog = page.getByRole("dialog", { name: "Compte créé", exact: true });
          await expect(
            createdDialog,
            "a confirmed creation opens the success popup",
          ).toBeVisible({ timeout: 30_000 });
          await expect(createdDialog, "the popup names the created person and email").toContainText(displayName);
          await expect(createdDialog, "the popup names the created person and email").toContainText(staffEmail);
          await expect(createdDialog, "the popup names the chosen role").toContainText(roleOneName);
          await expect(createdDialog, "the popup names the chosen site").toContainText(primarySite.name);
          await expect(
            createdDialog.getByText("Cette personne doit se connecter avec le mot de passe temporaire et le changer dans les 72 heures."),
            "the popup explains the next step",
          ).toBeVisible();
          await expect(page.locator("body"), "creation never displays the credential").not.toContainText(/(?:password|mot de passe[^.]{0,20}) ?:/i);
          await createdDialog.getByRole("button", { name: "Fermer", exact: true }).click();
          await expect(createdDialog, "closing the popup returns to the team").toHaveCount(0);
          await expect(addStaff, "focus returns to its opener").toBeFocused();
          const created = page.getByRole("list", { name: "Personnes de l’équipe" }).getByRole("link", { name: displayName });
          await expect(created, "the new person is listed with the role and site").toContainText(`${roleOneName} · ${primarySite.name}`);
          await addStaff.click();
          await expect(page.getByLabel("Nom", { exact: true }), "the next form starts empty").toHaveValue("");
          await expect(page.getByLabel("E-mail", { exact: true }), "the next form starts empty").toHaveValue("");
          await expect(page.getByLabel("Rôle personnalisé"), "the next form starts empty").toHaveValue("");
          await expect(
            page.getByRole("checkbox", { name: primarySite.name, exact: true }),
            "the next form starts empty",
          ).not.toBeChecked();
          await expect(
            page.getByText("Un mot de passe temporaire est envoyé par le canal prévu."),
            "the delivery note stays visible instead of the credential",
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
          expect(delivered.subject, "the mail is written for a staff member").toMatch(/^Votre accès Gymtrack pour \S/);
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
            freshPage.getByRole("heading", { name: "Choisissez votre mot de passe", exact: true }),
            "first sign-in requires the password change",
          ).toBeVisible({ timeout: 30_000 });
          const changedPassword = `Changed-${randomUUID().slice(0, 12)}-pass!`;
          await freshPage.getByLabel("Mot de passe temporaire actuel").fill(temporaryPassword);
          await freshPage.getByLabel("Nouveau mot de passe", { exact: true }).fill(changedPassword);
          await freshPage.getByLabel("Confirmer le nouveau mot de passe").fill(changedPassword);
          await freshPage.getByRole("button", { name: "Modifier le mot de passe" }).click();
          await expect(
            freshPage,
            "staff password change enters the dashboard automatically",
          ).toHaveURL(/\/dashboard/, { timeout: 30_000 });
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
        const staffFullName = `${staffFirst} ${stamp}`;
        const ownerFullName = `${ownerFirst} ${stamp}`;
        createdMemberFullNames.push(staffFullName, ownerFullName);
        await test.step("staff creates a member at the granted site", async () => {
          await addMemberControl(activeStaffPage).click();
          const dialog = activeStaffPage.getByRole("dialog", { name: "Ajouter un membre" });
          await dialog.getByLabel("Site", { exact: true }).selectOption(primarySite.id);
          await dialog.getByLabel("Nom complet", { exact: true }).fill(staffFullName);
          await dialog.getByRole("button", { name: "Ajouter le membre" }).click();
          await activeStaffPage.getByRole("dialog", { name: "Membre ajouté" }).getByRole("link", { name: "Voir le membre" }).click();
          await expect(activeStaffPage, "confirmation opens the new member detail").toHaveURL(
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
            activeStaffPage.getByRole("link", { name: "Modifier le membre" }),
            "update grant missing so no edit control appears",
          ).toHaveCount(0);
        });

        await test.step("Owner creates a distinct member at the secondary site", async () => {
          await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
          await page.goto(membersUrl(organizationId));
          await addMemberControl(page).click();
          const dialog = page.getByRole("dialog", { name: "Ajouter un membre" });
          await dialog.getByLabel("Site", { exact: true }).selectOption(secondarySite.id);
          await dialog.getByLabel("Nom complet", { exact: true }).fill(ownerFullName);
          await dialog.getByRole("button", { name: "Ajouter le membre" }).click();
          await page.getByRole("dialog", { name: "Membre ajouté" }).getByRole("link", { name: "Voir le membre" }).click();
          await expect(page, "owner confirmation opens its member detail").toHaveURL(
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
            page.getByRole("heading", { name: "Modifier les autorisations", exact: true }),
            "edit surface renders on the role detail",
          ).toBeVisible();
          expect(storedKeys(), "role starts with read and create only").toEqual([
            "members.create",
            "members.read",
          ]);
        });

        await test.step("preview shows the added grant and the affected staff count", async () => {
          const membersGroup = page.getByRole("group", { name: "Membres", exact: true });
          await membersGroup.getByRole("checkbox", { name: "Modifier les membres" }).check();
          await page.getByRole("button", { name: "Voir la modification" }).click();
          await expect(
            page.getByRole("heading", { name: "Aperçu · 1 personne concernée", exact: true }),
            "preview reports the single affected employee",
          ).toBeVisible({ timeout: 30_000 });
          await expect(
            page.getByRole("heading", { name: "Autorisations ajoutées" }),
            "added section renders",
          ).toBeVisible();
          await expect(
            page.getByText("Modifier les membres · Disponible"),
            "added update grant is named in the preview",
          ).toBeVisible();
          await expect(
            page.getByRole("heading", { name: "Autorisations retirées" }),
            "removed section renders",
          ).toBeVisible();
          await expect(
            page.getByRole("link", { name: /^Personne 1/ }),
            "preview links to the affected staff member",
          ).toHaveAttribute("href", staffDetailUrl(staffId));
          await expect(
            page.getByRole("main").getByText(new RegExp(`${staffId}|${primarySite.id}|members\\.update`)),
            "preview shows no identifier or permission key",
          ).toHaveCount(0);
        });

        await test.step("changing the selection clears the stale preview", async () => {
          const membersGroup = page.getByRole("group", { name: "Membres", exact: true });
          await membersGroup.getByRole("checkbox", { name: "Modifier les membres" }).uncheck();
          await expect(
            page.getByRole("button", { name: "Confirmer la modification" }),
            "stale preview is discarded when the selection changes",
          ).toHaveCount(0);
        });

        await test.step("cancel leaves the stored definition untouched", async () => {
          const membersGroup = page.getByRole("group", { name: "Membres", exact: true });
          await membersGroup.getByRole("checkbox", { name: "Modifier les membres" }).check();
          await page.getByRole("button", { name: "Voir la modification" }).click();
          await expect(
            page.getByRole("heading", { name: "Aperçu · 1 personne concernée", exact: true }),
            "second preview renders before cancel",
          ).toBeVisible({ timeout: 30_000 });
          await page.getByRole("button", { name: "Annuler", exact: true }).click();
          await expect(
            page.getByRole("button", { name: "Confirmer la modification" }),
            "cancel discards the preview",
          ).toHaveCount(0);
          expect(storedKeys(), "cancel mutates no stored permission").toEqual([
            "members.create",
            "members.read",
          ]);
        });

        await test.step("confirm persists the added grant", async () => {
          const membersGroup = page.getByRole("group", { name: "Membres", exact: true });
          await membersGroup.getByRole("checkbox", { name: "Modifier les membres" }).check();
          await page.getByRole("button", { name: "Voir la modification" }).click();
          await expect(
            page.getByRole("heading", { name: "Aperçu · 1 personne concernée", exact: true }),
            "third preview renders before confirm",
          ).toBeVisible({ timeout: 30_000 });
          await page.getByRole("button", { name: "Confirmer la modification" }).click();
          await expect(
            page.getByText("Autorisations mises à jour."),
            "confirmation acknowledges the persisted change",
          ).toBeVisible({ timeout: 30_000 });
          expect(storedKeys(), "confirmed grant is stored").toEqual([
            "members.create",
            "members.read",
            "members.update",
          ]);
          const storedSection = page.getByRole("region", { name: "Autorisations", exact: true });
          await expect(
            storedSection.getByText("Modifier les membres", { exact: true }),
            "stored section lists the confirmed grant",
          ).toBeVisible();
          await staffPage.reload();
          await expect(
            staffPage.getByRole("link", { name: "Modifier le membre" }),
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
            page.getByRole("heading", { name: "Modifier le rôle et les sites" }),
            "reassignment surface renders for active custom staff",
          ).toBeVisible();
        });

        const before = readStaffRow(queryRows, staffId);
        expect(before.customRoleId, "reassignment starts from the first role").toBe(roleOneId);

        await test.step("preview summarizes the exact role and site change", async () => {
          await page.getByLabel("Nouveau rôle personnalisé").selectOption(roleTwoId);
          await page.getByRole("checkbox", { name: primarySite.name, exact: true }).uncheck();
          await page.getByRole("checkbox", { name: secondarySite.name, exact: true }).check();
          await page.getByRole("button", { name: "Voir la modification exacte" }).click();
          await expect(
            page.getByRole("dialog", { name: /^Modifier l’accès de .+\?$/ }),
            "preview opens the access review dialog",
          ).toBeVisible({ timeout: 30_000 });
          await expect(
            page.getByRole("dialog").getByText(
              new RegExp(
                `${escapeRegExp(roleOneName)}.*devient.*${escapeRegExp(roleTwoName)}`,
              ),
            ),
            "preview names the current and proposed roles",
          ).toBeVisible();
          await expect(
            page.getByRole("dialog").locator("div", { has: page.getByText("Sites ajoutés", { exact: true }) }).last().getByText(secondarySite.name, { exact: true }),
            "preview names the added site",
          ).toBeVisible();
          await expect(
            page.getByRole("dialog").locator("div", { has: page.getByText("Sites retirés", { exact: true }) }).last().getByText(primarySite.name, { exact: true }),
            "preview names the removed site",
          ).toBeVisible();
          await expect(
            page.getByRole("dialog").getByText("Pourra maintenant", { exact: true }),
            "the earlier role edit already grants update, so no additional grant is added",
          ).toHaveCount(0);
          await expect(
            page.getByRole("dialog").getByText(/proposition|expire/i),
            "the review shows no proposal ID or UTC expiry",
          ).toHaveCount(0);
          await expect(
            page.getByRole("dialog").getByText("members.create", { exact: false }),
            "the review shows readable permission names, not codes",
          ).toHaveCount(0);
          await expect(
            page.getByRole("dialog").locator("div", { has: page.getByText("Ne pourra plus", { exact: true }) }).last().getByRole("listitem"),
            "preview names the effective removed grant with a readable name",
          ).toBeVisible();
        });

        await test.step("cancel leaves role, sites and revision untouched", async () => {
          await page.getByRole("dialog").getByRole("button", { name: "Annuler", exact: true }).click();
          await expect(
            page.getByRole("dialog"),
            "cancel discards the assignment preview",
          ).toHaveCount(0);
          const cancelled = readStaffRow(queryRows, staffId);
          expect(cancelled, "cancel mutates no assignment field").toEqual(before);
        });

        await test.step("confirm applies role, sites and revision atomically", async () => {
          await page.getByRole("button", { name: "Voir la modification exacte" }).click();
          await expect(
            page.getByRole("dialog", { name: /^Modifier l’accès de .+\?$/ }),
            "second preview renders before confirm",
          ).toBeVisible({ timeout: 30_000 });
          await page.getByRole("dialog").getByRole("button", { name: "Confirmer la modification", exact: true }).click();
          await expect(
            page.getByRole("dialog", { name: "Accès mis à jour", exact: true }),
            "confirmation acknowledges the applied change",
          ).toBeVisible({ timeout: 30_000 });
          await page.getByRole("dialog").getByRole("button", { name: "Fermer", exact: true }).click();
          await expect(
            page.getByRole("status").filter({ hasText: "Accès mis à jour" }),
            "the page keeps a clear success after the dialog closes",
          ).toBeVisible({ timeout: 30_000 });
          await expect(page.locator("dd").getByText(`Rôle personnalisé : ${roleTwoName}`, { exact: true })).toBeVisible();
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
            activeStaffPage.getByText("Création de membre indisponible"),
            "direct creation navigation is refused without the create grant",
          ).toBeVisible();
          await expect(
            activeStaffPage.getByRole("button", { name: "Ajouter le membre" }),
            "no creation submit is offered",
          ).toHaveCount(0);
        });

        await test.step("update grant still applies at the granted site", async () => {
          await activeStaffPage.goto(membersUrl(organizationId));
          const detailLinks = activeStaffPage
            .getByRole("listitem")
            .filter({ hasText: "OwnerMade" })
            .getByRole("link", { name: "Voir le membre" });
          await expect(detailLinks, "granted record opens").toHaveCount(1);
          await detailLinks.click();
          await expect(
            activeStaffPage.getByRole("link", { name: "Modifier le membre" }),
            "update grant offers the edit control at the granted site",
          ).toBeVisible();
        });

        await test.step("independent API proof denies the revoked-site write", async () => {
          const deniedId = randomUUID();
          const beforeMembers = acceptance.harness.queryRows(
            `SELECT id, full_name, first_name, last_name, updated_at FROM app.customers WHERE id = '${staffMemberId}' AND organization_id = '${organizationId}'`,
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
            `SELECT id, full_name, first_name, last_name, updated_at FROM app.customers WHERE id = '${staffMemberId}' AND organization_id = '${organizationId}'`,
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
            page.getByRole("heading", { name: "Désactiver l’accès" }),
            "deactivation surface renders for active staff",
          ).toBeVisible();
          const before = readStaffRow(queryRows, staffId);
          expect(before.status, "staff access is active before deactivation is offered").toBe("active");
          await page.getByRole("button", { name: "Désactiver cette personne" }).click();
          await expect(
            page.getByText("Cette personne perdra immédiatement l’accès à cette salle."),
            "confirmation explains the immediate revocation",
          ).toBeVisible();
        });

        await test.step("cancel keeps the account active", async () => {
          await page.getByRole("button", { name: "Annuler", exact: true }).click();
          await expect(
            page.getByRole("button", { name: "Confirmer la désactivation" }),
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
          await page.getByRole("button", { name: "Désactiver cette personne" }).click();
          await page.getByRole("button", { name: "Confirmer la désactivation" }).click();
          await expect(
            page.getByRole("main").getByRole("status").filter({ hasText: "Cette personne est désactivée." }),
            "deactivation confirms the revocation",
          ).toHaveText("Cette personne est désactivée. Son accès à cette salle a pris fin immédiatement. Son compte, son accès à d’autres salles et son historique sont conservés. Vous ne pouvez pas réactiver cette personne.", { timeout: 30_000 });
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
            page.getByRole("definition").filter({ hasText: /^Révoqué$/ }),
            "detail shows the terminal state",
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Désactiver cette personne" }),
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
              name: "Membres indisponibles",
              level: 1,
            }),
            "revoked staff sees the members access failure state",
          ).toBeVisible();
          await expect(
            activeStaffPage.getByText(
              "Vous n’avez pas accès à cette salle ou à ce site.",
              { exact: true },
            ),
            "the page identifies the missing organization access",
          ).toBeVisible();
          await expect(
            activeStaffPage.getByRole("link", { name: "Voir le membre" }),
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
      if (createdMemberFullNames.length > 0) {
        const values = createdMemberFullNames.map((name) => `'${name}'`).join(", ");
        acceptance.harness.adminSql(
          `DELETE FROM app.customers WHERE organization_id = '${organizationId}' AND full_name IN (${values})`,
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
        page.getByText("Propriétaire (protégé)", { exact: true }),
        "owner row is marked protected",
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Désactiver cette personne" }),
        "protected owner is offered no deactivation",
      ).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Désactiver l’accès" }),
        "no deactivation section renders for the owner",
      ).toHaveCount(0);
    });


  });

  test("Adding a person asks before closing with typed values, then creates one account named in the confirmation", async ({ page }) => {
    const stamp = randomUUID().slice(0, 8);
    const staffEmail = `unsaved-staff-${stamp}@example.test`;
    const displayName = `Karim Draft ${stamp}`;
    await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
    await page.goto(staffUrl());
    const addStaff = page.getByRole("button", { name: "Ajouter une personne", exact: true });
    const form = page.getByRole("dialog", { name: "Ajouter une personne", exact: true });
    const name = form.getByLabel("Nom", { exact: true });
    const discardDialog = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" });

    await addStaff.click();
    await expect(name).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(form, "an untouched form closes without a question").toHaveCount(0);
    await expect(addStaff).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(name).toBeFocused();
    await name.fill("Discarded Draft");
    await form.getByRole("button", { name: "Fermer la fenêtre" }).click();
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole("button", { name: "Continuer la saisie" }).click();
    await expect(name).toHaveValue("Discarded Draft");
    await page.keyboard.press("Escape");
    await discardDialog.getByRole("button", { name: "Abandonner", exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(addStaff).toBeFocused();

    await addStaff.click();
    await expect(name).toHaveValue("");
    await name.fill(displayName);
    const email = form.getByLabel("E-mail", { exact: true });
    await email.fill("karim@example");
    const roleSelect = form.locator('select[name="customRoleId"]');
    const roleOptions = roleSelect.locator("option:not([disabled]):not([value='cashier'])");
    await expect(roleOptions).not.toHaveCount(0, { timeout: 15_000 });
    const firstRole = await roleOptions.first().getAttribute("value");
    expect(firstRole).toBeTruthy();
    await roleSelect.selectOption(firstRole!);
    const site = form.getByLabel(primarySite.name, { exact: true });
    await site.check();
    await form.getByRole("button", { name: "Créer le compte", exact: true }).click();
    await expect(form.getByRole("alert")).toContainText("Saisissez une adresse e-mail complète");
    await expect(email, "the refused field takes the focus").toBeFocused();
    await expect(name).toHaveValue(displayName);
    await expect(email).toHaveValue("karim@example");
    await expect(roleSelect).toHaveValue(firstRole!);
    await expect(site).toBeChecked();

    await email.fill(staffEmail);
    await form.getByRole("button", { name: "Créer le compte", exact: true }).click();
    const createdDialog = page.getByRole("dialog", { name: "Compte créé" });
    await expect(createdDialog).toBeVisible({ timeout: 30_000 });
    await expect(createdDialog).toContainText(displayName);
    await expect(form, "the form closes after a confirmed creation").toHaveCount(0);
    await createdDialog.getByRole("button", { name: "Créer un autre compte" }).click();
    await expect(createdDialog).toHaveCount(0);
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(discardDialog).toHaveCount(0);
    await expect(form).toHaveCount(0);
    await expect(addStaff).toBeFocused();
  });

  test("the team comes first and the complete row opens the staff page by pointer and keyboard", async ({ page }) => {
    const { manager } = JOURNEY_FIXTURES;
    const detailUrl = staffDetailUrl(manager.staffMembershipId);
    await signInWithPassword(page, JOURNEY_FIXTURES.owner.email, FIXTURE_PASSWORD);
    await page.goto(staffUrl());
    const team = page.getByRole("list", { name: "Personnes de l’équipe" });
    const row = team.locator(`a[href="${detailUrl}"]`);
    await expect(row).toContainText(primarySite.name);
    await expect(row).toContainText("Actif");
    await expect(team.getByRole("link").first()).toBeInViewport();
    const teamBox = await team.boundingBox();
    const pinBox = await page.getByRole("heading", { name: "Code de caisse", exact: true }).boundingBox();
    expect(teamBox!.y + teamBox!.height, "Code de caisse is below the team").toBeLessThanOrEqual(pinBox!.y);
    const item = await team.getByRole("listitem").filter({ has: page.locator(`a[href="${detailUrl}"]`) }).boundingBox();
    const target = await row.boundingBox();
    expect(target!.width).toBeGreaterThanOrEqual(item!.width - 2);
    expect(target!.height).toBeGreaterThanOrEqual(44);

    await row.click({ position: { x: target!.width - 8, y: target!.height / 2 } });
    await expect(page).toHaveURL(new URL(detailUrl, page.url()).href);
    await expect(page.getByRole("heading", { name: "Informations de la personne", exact: true })).toBeVisible();

    await page.goto(staffUrl());
    await row.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new URL(detailUrl, page.url()).href);
  });
});
