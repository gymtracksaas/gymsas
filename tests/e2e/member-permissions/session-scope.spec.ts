import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { captureProofScreenshot } from "../proof-screenshot.ts";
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
  const dialog = page.getByRole("dialog", { name: "Ajouter un membre" });
  await dialog.getByLabel("Site", { exact: true }).selectOption(siteId);
  await dialog.getByLabel("Prénom", { exact: true }).fill(firstName);
  await dialog.getByLabel("Nom", { exact: true }).fill("Scope");
  await dialog.getByRole("button", { name: "Ajouter le membre" }).click();
  await page.getByRole("dialog", { name: "Membre ajouté" }).getByRole("link", { name: "Voir le membre" }).click();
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
      { overdue: expect.objectContaining({ items: expect.any(Array), hasMore: expect.any(Boolean) }) },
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
          memberRecord(page, primaryFirst).getByRole("link", { name: "Voir le membre" }),
          "list links stay scoped to the selected organization",
        ).toHaveAttribute("href", new RegExp(`organization=${primary.id}`));
      });
      await test.step("the organization switch shows only the secondary record", async () => {
        await page.goto(membersUrl(primary.id));
        await page.getByRole("button", { name: "Menu du compte", exact: true }).click();
        await page.getByRole("menuitem", { name: /^Changer d’organisation/ }).click();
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
          page.getByText("Ce membre n’est pas disponible dans la salle sélectionnée."),
          "a cross-organization detail read is denied",
        ).toBeVisible();
        await expect(
          page.getByRole("link", { name: "Modifier le membre" }),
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
          page.getByText("Vous n’avez pas accès à cette salle ou à ce site."),
          "a foreign site filter is denied instead of displayed",
        ).toBeVisible();
        await expect(
          memberRecord(page, primaryFirst),
          "the denied foreign filter displays no record",
        ).toHaveCount(0);
        await page.goto(membersUrl(JOURNEY_ORGANIZATIONS.secondary.id));
        await expect(
          page.getByText("Vous n’avez pas accès à cette salle ou à ce site."),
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
          page.getByRole("heading", { name: "Membres", exact: true }),
          "the members workspace still renders",
        ).toBeVisible();
        await expect(
          page.getByText(
            "Aucun site n’est accessible pour créer un membre. Vous pouvez toujours voir les membres existants que votre accès autorise.",
          ),
          "zero sites explain the missing creation control",
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Ajouter un membre", exact: true }),
          "no create button is offered without a site",
        ).toHaveCount(0);
        await expect(
          page.getByRole("link", { name: "Ajouter un membre" }),
          "no create link is offered without a site",
        ).toHaveCount(0);
        await expect(
          page.getByText("Membres indisponibles"),
          "the no-site state is not a workspace denial",
        ).toHaveCount(0);
      });
      await test.step("plan list and detail reads stay organization-wide", async () => {
        await page.goto(plansUrl(organization.id));
        await expect(
          page.getByRole("heading", { name: "Formules", exact: true }),
          "the plans workspace still renders",
        ).toBeVisible();
        await expect(
          page.getByText("Votre rôle ne permet pas de voir les formules."),
          "plan reads are not denied for zero sites",
        ).toHaveCount(0);
        const planRow = page.getByRole("listitem").filter({ hasText: planName });
        const viewPlan = planRow.getByRole("link", { name: "Voir la formule" });
        await expect(
          viewPlan,
          "the distinct organization plan appears with a readable detail link",
        ).toHaveAttribute(
          "href",
          `/dashboard/plans/${planId}?organization=${organization.id}`,
        );
        await expect(
          page.getByRole("link", { name: "Ajouter une formule" }),
          "a manager receives no Owner plan creation control",
        ).toHaveCount(0);
        await viewPlan.click();
        await expect(
          page.getByRole("heading", { name: planName, exact: true }),
          "the selected plan detail loads",
        ).toBeVisible();
        await expect(page.getByText("137,25 MAD", { exact: true }), "the plan price is readable").toBeVisible();
        await expect(page.getByText("3 mois", { exact: true }), "the plan duration is readable").toBeVisible();
        await expect(page.getByText("Active", { exact: true }), "the plan status is readable").toBeVisible();
        await expect(page.getByText("Sans description", { exact: true }), "the plan description state is readable").toBeVisible();
        await expect(
          page.getByRole("link", { name: "Modifier la formule" }),
          "a manager receives no Owner plan edit control",
        ).toHaveCount(0);
      });
    } finally {
      acceptance.harness.adminSql(
        `DELETE FROM app.membership_plans WHERE id = '${planId}' AND organization_id = '${organization.id}';`,
      );
    }
  });

  test("a suspended manager sees assigned history without site filters or writes", async ({
    acceptance,
    page,
  }) => {
    const { id: organizationId } = JOURNEY_ORGANIZATIONS.primary;
    const assignedSite = JOURNEY_SITES.primary.id;
    const otherSite = JOURNEY_SITES.secondary.id;
    const assignedMember = randomUUID();
    const otherMember = randomUUID();
    const plan = randomUUID();
    try {
      acceptance.harness.adminSql(`
        BEGIN;
        INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
          VALUES ('${assignedMember}', '${organizationId}', '${assignedSite}', 'Assigned', 'History', 'active'),
                 ('${otherMember}', '${organizationId}', '${otherSite}', 'Unassigned', 'History', 'active');
        INSERT INTO app.membership_plans (id, organization_id, name, duration_months, price)
          VALUES ('${plan}', '${organizationId}', 'Historical Plan', 1, 200.00);
        INSERT INTO app.memberships
          (organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
          VALUES ('${organizationId}', '${assignedSite}', '${assignedMember}', '${plan}', '2025-01-01', '2025-02-01', 'active'),
                 ('${organizationId}', '${otherSite}', '${otherMember}', '${plan}', '2025-01-01', '2025-02-01', 'active');
        UPDATE app.organizations SET status = 'suspended' WHERE id = '${organizationId}';
        COMMIT;
      `);
      await signIn(page, JOURNEY_FIXTURES.manager);

      await page.goto(membersUrl(organizationId));
      await expect(page.getByText("Assigned History", { exact: true })).toBeVisible();
      await expect(page.getByText("Unassigned History", { exact: true })).toHaveCount(0);
      await expect(page.locator("select[name=siteId]")).toHaveCount(0);
      await expect(addMemberControl(page)).toHaveCount(0);

      await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships?organization=${organizationId}`);
      await expect(page.getByText("Assigned History", { exact: true })).toBeVisible();
      await expect(page.getByText("Unassigned History", { exact: true })).toHaveCount(0);
      await expect(page.locator("select[name=siteId]")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Créer un abonnement", exact: true })).toHaveCount(0);

      await page.goto(editMemberUrl(assignedMember, organizationId));
      await expect(page.getByText("Membre en lecture seule")).toBeVisible();
    } finally {
      acceptance.harness.adminSql(`
        BEGIN;
        UPDATE app.organizations SET status = 'active' WHERE id = '${organizationId}';
        DELETE FROM app.memberships WHERE membership_plan_id = '${plan}';
        DELETE FROM app.membership_plans WHERE id = '${plan}';
        DELETE FROM app.customers WHERE id IN ('${assignedMember}', '${otherMember}');
        COMMIT;
      `);
    }
  });

  test("a suspended owner reads history without write controls", async ({
    acceptance,
    page,
  }) => {
    const suspended = JOURNEY_ORGANIZATIONS.suspended;
    const members = acceptance.harness.queryRows(
      `SELECT id, first_name, last_name FROM app.customers WHERE organization_id = '${suspended.id}'`,
    );
    expect(members.length, "the suspended organization keeps readable history").toBeGreaterThanOrEqual(1);
    const firstMember = members[0];
    if (firstMember === undefined) {
      throw new Error("Expected at least one suspended member row");
    }
    const memberId = requiredText(firstMember, "id");
    const memberName = `${requiredText(firstMember, "first_name")} ${requiredText(firstMember, "last_name")}`;
    await signIn(page, JOURNEY_FIXTURES.suspendedOwner);
    await test.step("the historical member stays readable without edits", async () => {
      await page.goto(memberUrl(memberId, suspended.id));
      await expect(
        page.getByRole("heading", { name: memberName }),
        "the suspended record remains visible",
      ).toBeVisible();
      await expect(
        page.getByText("Cette salle est en lecture seule. Vous pouvez voir ce membre, mais pas le modifier."),
        "the suspended detail names its read-only state",
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Modifier le membre" }),
        "the suspended detail offers no edit control",
      ).toHaveCount(0);
    });
    await test.step("direct edit navigation stays read-only", async () => {
      await page.goto(editMemberUrl(memberId, suspended.id));
      await expect(
        page.getByText("Membre en lecture seule"),
        "direct edit navigation names its read-only state",
      ).toBeVisible();
      await expect(
        page.getByText("Votre accès actuel à la salle ou au site ne permet pas de modifier ce membre."),
        "the direct edit states the reason",
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Enregistrer le membre" }),
        "the read-only edit offers no save control",
      ).toHaveCount(0);
    });
    await test.step("lists offer no write controls in the suspended organization", async () => {
      await page.goto(membersUrl(suspended.id));
      await expect(
        page.getByText("Cette salle est en lecture seule. Vous pouvez toujours voir les membres que votre accès actuel autorise."),
        "the suspended list names its read-only state",
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Ajouter un membre", exact: true }),
        "the suspended list offers no creation control",
      ).toHaveCount(0);
      await page.goto(plansUrl(suspended.id));
      await expect(
        page.getByText("Cette salle est en lecture seule. Vous pouvez voir les formules que votre accès actuel autorise."),
        "the suspended plans list names its read-only state",
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Ajouter une formule" }),
        "the suspended plans list offers no creation control",
      ).toHaveCount(0);
    });
  });

  test("a site access revoked while the edit form is open denies the next write", async ({
    acceptance,
    page,
  }) => {
    const stamp = randomUUID();
    const firstName = `Stale${stamp}`;
    const changedName = `Revoked${stamp}`;
    const manager = JOURNEY_FIXTURES.manager;
    let memberId = "";
    let before: Array<Record<string, unknown>> = [];
    const rows = acceptance.harness.queryRows(
      `SELECT id, organization_id, site_id FROM app.site_assignments WHERE staff_membership_id = '${manager.staffMembershipId}' AND revoked_at IS NULL`,
    );
    expect(rows.length, "the manager starts with a site assignment").toBeGreaterThanOrEqual(1);
    const firstRow = rows[0];
    if (firstRow === undefined) {
      throw new Error("Expected at least one site assignment row");
    }
    const organizationId = requiredText(firstRow, "organization_id");
    const siteId = requiredText(firstRow, "site_id");
    const restoreValues = rows
      .map(
        (row) =>
          `('${requiredText(row, "id")}', '${requiredText(row, "organization_id")}', '${manager.staffMembershipId}', '${requiredText(row, "site_id")}')`,
      )
      .join(", ");
    try {
      await signIn(page, manager);
      await test.step("open the edit form with an unsaved change", async () => {
        await createMemberAtSite(page, organizationId, siteId, firstName);
        memberId = memberIdFromDetailUrl(page.url());
        before = acceptance.harness.queryRows(
          `SELECT * FROM app.customers WHERE id = '${memberId}' AND organization_id = '${organizationId}'`,
        );
        expect(before, "the editable row exists before site revocation").toHaveLength(1);
        await page.goto(editMemberUrl(memberId, organizationId));
        await expect(
          page.getByRole("button", { name: "Enregistrer le membre" }),
          "the edit form is writable before revocation",
        ).toBeVisible();
        await page.getByLabel("Prénom", { exact: true }).fill(changedName);
      });
      acceptance.harness.adminSql(
        `DELETE FROM app.site_assignments WHERE staff_membership_id = '${manager.staffMembershipId}' AND revoked_at IS NULL;`,
      );
      await test.step("the next dispatched write is denied live", async () => {
        await page.getByRole("button", { name: "Enregistrer le membre" }).click();
        await expect(
          page.getByRole("main").getByRole("alert"),
          "the live site check denies the dispatched write",
        ).toHaveText("Ce membre n’est pas disponible dans la salle sélectionnée.", { timeout: 30_000 });
        await expect(
          page.getByRole("button", { name: "Enregistrer le membre" }),
          "the denied form stays open for recovery",
        ).toBeVisible();
      });
      await test.step("a reload denies too and the stored row is unchanged", async () => {
        await page.reload();
        await expect(
          page.getByText("Ce membre n’est pas disponible dans la salle sélectionnée."),
          "the reload repeats the denial instead of the form",
        ).toBeVisible();
        const stored = acceptance.harness.queryRows(
          `SELECT * FROM app.customers WHERE id = '${memberId}' AND organization_id = '${organizationId}'`,
        );
        expect(stored, "the denied write preserves every stored member field").toEqual(before);
      });
    } finally {
      acceptance.harness.adminSql(
        `INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES ${restoreValues} ON CONFLICT (id) DO NOTHING;`,
      );
      acceptance.harness.adminSql(
        `DELETE FROM app.customers WHERE organization_id = '${organizationId}' AND first_name IN ('${firstName}', '${changedName}');`,
      );
    }
  });
});

test.describe("session expiry", () => {
  test("an idle session warns in every tab, extends once and then signs every tab out", async ({ page, context, acceptance }, testInfo) => {
    const owner = JOURNEY_FIXTURES.owner;
    const renewals: string[] = [];
    context.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/session/activity") renewals.push(request.method());
    });
    await context.clock.install();
    await signIn(page, owner);
    const second = await context.newPage();
    const warnings = [page, second].map((tab) => tab.getByRole("alertdialog", { name: "Êtes-vous toujours là ?" }));
    for (const tab of [page, second]) {
      await tab.goto(membersUrl(owner.organizationId));
      await expect(tab.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
    }

    await context.clock.fastForward("58:30");
    for (const warning of warnings) await expect(warning).toBeVisible();
    expect(renewals, "an idle page sends no activity").toEqual([]);
    await captureProofScreenshot(page, testInfo, "session expiry warning", { fullPage: false });

    await page.getByRole("button", { name: "Rester connecté", exact: true }).click();
    for (const warning of warnings) await expect(warning).toBeHidden();
    expect(renewals).toEqual(["POST"]);
    expect(acceptance.harness.queryRows(
      `SELECT auth_user_id::text AS id FROM realtime_auth.session_activity WHERE auth_user_id = '${owner.userId}'`,
    )).toContainEqual({ id: owner.userId });

    await context.clock.fastForward("01:01:00");
    for (const tab of [page, second]) {
      await expect(tab).toHaveURL((url) => url.pathname === "/" || url.pathname === "/login");
      await expect(tab.getByRole("heading", { name: "Membres", exact: true })).toHaveCount(0);
    }
    expect((await context.cookies()).filter(({ name }) => name.startsWith("sb-"))).toEqual([]);
    expect(renewals, "expiry sends no activity").toEqual(["POST"]);
    await second.close();
  });

  test("the server refuses a session at its eight hour limit in the browser and for a copied token", async ({ page, acceptance, request }) => {
    const owner = JOURNEY_FIXTURES.owner;
    const headers = { Authorization: `Bearer ${acceptance.auth.tokenFor(owner)}`, "X-Organization-Id": owner.organizationId };
    await signIn(page, owner);
    await page.goto(membersUrl(owner.organizationId));
    await expect(page.getByRole("heading", { name: "Membres", exact: true })).toBeVisible();
    expect((await request.get(`${LOCAL_API_URL}/members`, { headers })).status()).toBe(200);
    try {
      acceptance.harness.adminSql(`UPDATE auth.sessions SET created_at = now() - interval '8 hours' WHERE user_id = '${owner.userId}'`);
      for (const refused of [
        await request.get(`${LOCAL_API_URL}/members`, { headers }),
        await request.post(`${LOCAL_API_URL}/session/activity`, { headers }),
      ]) {
        expect(refused.status()).toBe(401);
        expect(await refused.json()).toMatchObject({ code: "SESSION_INVALIDATED" });
      }
      await page.reload();
      await expect(page.getByText("Votre session est terminée. Reconnectez-vous.", { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Membres", exact: true })).toHaveCount(0);
      await page.getByRole("link", { name: "Se connecter", exact: true }).click();
      await expect(page).toHaveURL((url) => url.pathname === "/login");
      await expect(page.getByRole("button", { name: "Se connecter", exact: true })).toBeVisible();
    } finally {
      acceptance.harness.adminSql(`UPDATE auth.sessions SET created_at = now() WHERE user_id = '${owner.userId}'`);
    }
  });
});
