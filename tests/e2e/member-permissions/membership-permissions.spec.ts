import { randomUUID } from "node:crypto";
import { test, expect } from "./journey-fixtures.ts";
import { signIn, chooseMembershipMember, choosePayment, oneMonthEnd } from "./browser-steps.ts";
import {
  JOURNEY_FIXTURES,
  JOURNEY_SITES,
  LOCAL_WEB_URL,
  type MemberAcceptanceHarness,
} from "./local-harness.ts";

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(120_000);

const staff = JOURNEY_FIXTURES.scopedStaff;
const organizationId = staff.organizationId;
const site = JOURNEY_SITES.primary;

function dates(): { start: string; end: string } {
  const now = new Date();
  const format = (dayOffset: number) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  return { start: format(-30), end: format(300) };
}

async function withCustomRole(
  acceptance: MemberAcceptanceHarness,
  roleId: string,
  roleName: string,
  grants: readonly string[],
  useRole: () => Promise<void>,
): Promise<void> {
  const rows = acceptance.harness.queryRows(`
    SELECT role::text AS role, custom_role_id::text AS custom_role_id
    FROM app.staff_memberships WHERE id = '${staff.staffMembershipId}'
  `);
  expect(rows, "the scoped staff fixture has one original assignment").toHaveLength(1);
  const original = rows[0];
  if (!original) throw new Error("scoped staff assignment is missing");
  const originalRole = original.role;
  const originalCustomRoleId = original.custom_role_id;
  if (originalRole !== null && originalRole !== "owner" && originalRole !== "manager") {
    throw new Error("scoped staff fixture has an unexpected original role");
  }
  if (originalCustomRoleId !== null && (typeof originalCustomRoleId !== "string" || !/^[0-9a-f-]{36}$/i.test(originalCustomRoleId))) {
    throw new Error("scoped staff fixture has an invalid original custom role id");
  }
  const roleSql = originalRole === null ? "NULL" : `'${originalRole}'`;
  const customRoleSql = originalCustomRoleId === null ? "NULL" : `'${originalCustomRoleId}'`;
  try {
    acceptance.harness.adminSql(`
      INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
        VALUES ('${roleId}', '${organizationId}', '${roleName}', 1);
      INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
        VALUES ${grants.map((grant) => `('${roleId}', '${grant}')`).join(",")};
      UPDATE app.staff_memberships
        SET role = NULL, custom_role_id = '${roleId}'
        WHERE id = '${staff.staffMembershipId}';
    `);
    await useRole();
  } finally {
    acceptance.harness.adminSql(`
      UPDATE app.staff_memberships
        SET role = ${roleSql}, custom_role_id = ${customRoleSql}
        WHERE id = '${staff.staffMembershipId}';
      DELETE FROM app.staff_roles WHERE id = '${roleId}';
    `);
  }
}

test("custom role with all membership co-grants creates a membership", async ({ page, acceptance }) => {
  const stamp = randomUUID();
  const roleId = randomUUID();
  const memberId = randomUUID();
  const planId = randomUUID();
  const memberName = `Grant${stamp} Member`;
  const planName = `Grant Plan ${stamp}`;
  const { start } = dates();
  const end = oneMonthEnd(start);
  const grants = ["memberships.create", "memberships.read", "members.read", "plans.read", "periods.generate", "periods.read"];

  try {
    await test.step("arrange an active member and plan", async () => {
      acceptance.harness.adminSql(`
        INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
          VALUES ('${memberId}', '${organizationId}', '${site.id}', 'Grant${stamp}', 'Member', 'active');
        INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
          VALUES ('${planId}', '${organizationId}', '${planName}', 1, 120.00);
      `);
    });
    await withCustomRole(acceptance, roleId, `Grant ${stamp}`, grants, async () => {
      await test.step("create a membership through the fully granted browser role", async () => {
        await signIn(page, staff);
        await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships?organization=${encodeURIComponent(organizationId)}`);
        await page.getByRole("link", { name: "Créer un abonnement", exact: true }).click();
        await expect(page, "membership list opens creation for the fully granted role").toHaveURL(/\/dashboard\/memberships\/new/);
        await page.getByRole("combobox", { name: "Site", exact: true }).selectOption({ label: site.name });
        await chooseMembershipMember(page, `Grant${stamp}`, memberName);
        await page.getByLabel("Formule", { exact: true }).selectOption({ label: `${planName} · 120,00 MAD` });
        await page.getByLabel("Date de début", { exact: true }).fill(start);
        await expect(page.getByRole("radio", { name: "Encaisser", exact: true }), "a role without collection only records an unpaid membership").toHaveCount(0);
        await choosePayment(page, "Non payé");
        await page.getByRole("button", { name: "Enregistrer non payé · 120,00 MAD", exact: true }).click();
        await page.getByRole("dialog", { name: "Abonnement créé" }).getByRole("link", { name: "Voir l’abonnement" }).click();
        await expect(page, "creation lands on its membership detail").toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/, { timeout: 30_000 });
      });
      await test.step("confirm the stored membership matches the selected member and plan", async () => {
        await expect(page.getByRole("link", { name: memberName, exact: true }), "created membership names the selected member").toHaveAttribute("href", `/dashboard/members/${memberId}?organization=${organizationId}`);
        await expect(page.getByRole("link", { name: planName, exact: true }), "created membership names the selected plan").toHaveAttribute("href", `/dashboard/plans/${planId}?organization=${organizationId}`);
        const rows = acceptance.harness.queryRows(`SELECT customer_id::text AS customer_id, membership_plan_id::text AS plan_id, start_date::text AS start_date, end_date::text AS end_date, status::text AS status FROM app.memberships WHERE organization_id = '${organizationId}' AND customer_id = '${memberId}'`);
        expect(rows, "one membership is stored for the selected member").toHaveLength(1);
        expect(rows[0]?.customer_id, "stored membership has the selected member").toBe(memberId);
        expect(rows[0]?.plan_id, "stored membership has the selected plan").toBe(planId);
        expect(rows[0]?.start_date, "stored membership keeps the selected start date").toBe(start);
        expect(rows[0]?.end_date, "stored membership keeps the selected end date").toBe(end);
        expect(rows[0]?.status, "stored membership keeps the selected recorded status").toBe("active");
      });
    });
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.membership_periods WHERE membership_id IN (SELECT id FROM app.memberships WHERE customer_id = '${memberId}');
      DELETE FROM app.memberships WHERE customer_id = '${memberId}';
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

test("missing plan read co-grant hides creation and refuses its direct URL", async ({ page, acceptance }) => {
  const stamp = randomUUID();
  const roleId = randomUUID();
  const memberId = randomUUID();
  const grants = ["memberships.create", "memberships.read", "members.read"];

  try {
    await test.step("arrange an active member for the refused creation", async () => {
      acceptance.harness.adminSql(`
        INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
          VALUES ('${memberId}', '${organizationId}', '${site.id}', 'NoGrant${stamp}', 'Member', 'active');
      `);
    });
    await withCustomRole(acceptance, roleId, `No Grant ${stamp}`, grants, async () => {
      await test.step("verify the creation control and direct route are denied", async () => {
        await signIn(page, staff);
        await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships?organization=${encodeURIComponent(organizationId)}`);
        await expect(page.getByRole("heading", { name: "Abonnements", exact: true }), "membership list loads for the readable custom role").toBeVisible();
        await expect(page.getByRole("link", { name: "Créer un abonnement", exact: true }), "missing plan read grant removes membership creation control").toHaveCount(0);
        await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/new?organization=${encodeURIComponent(organizationId)}`);
        await expect(page.getByRole("heading", { name: "Créer un abonnement", exact: true }), "direct route remains on its refusal surface").toBeVisible();
        await expect(page.getByText("Ce rôle ne permet pas de créer un abonnement.", { exact: true }), "direct creation navigation is refused").toBeVisible();
        await expect(page.getByLabel("Membre actif", { exact: true }), "refused creation offers no choice-loading form").toHaveCount(0);
        await expect(page.getByRole("button", { name: "Créer un abonnement", exact: true }), "refused creation offers no submit control").toHaveCount(0);
        expect(acceptance.harness.queryRows(`SELECT id::text AS id FROM app.memberships WHERE organization_id = '${organizationId}' AND customer_id = '${memberId}'`), "refused navigation creates no membership row").toHaveLength(0);
      });
    });
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE id = '${memberId}';`);
  }
});

test("status-only role can update status while the membership agreement stays locked", async ({ page, acceptance }) => {
  const stamp = randomUUID();
  const roleId = randomUUID();
  const memberId = randomUUID();
  const planId = randomUUID();
  const membershipId = randomUUID();
  const planName = `Status Plan ${stamp}`;
  const { start, end } = dates();
  const grants = ["memberships.read", "memberships.update"];

  try {
    await test.step("arrange a membership with a recorded agreement", async () => {
      acceptance.harness.adminSql(`
        INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
          VALUES ('${memberId}', '${organizationId}', '${site.id}', 'Status${stamp}', 'Member', 'active');
        INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
          VALUES ('${planId}', '${organizationId}', '${planName}', 1, 200.00);
        INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
          VALUES ('${membershipId}', '${organizationId}', '${site.id}', '${memberId}', '${planId}', '${start}', '${end}', 'active');
      `);
    });
    await withCustomRole(acceptance, roleId, `Status ${stamp}`, grants, async () => {
      await signIn(page, staff);
      await test.step("confirm the membership and enter the status-only edit surface", async () => {
        await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/${membershipId}?organization=${encodeURIComponent(organizationId)}`);
        await expect(page.getByRole("heading", { name: "Détails de l’abonnement", exact: true }), "membership remains readable without dependent relation grants").toBeVisible();
        await page.getByRole("link", { name: "Modifier l’abonnement", exact: true }).click();
        await expect(page.getByText("Ce rôle peut modifier seulement le statut enregistré.", { exact: false }), "agreement restriction is explained").toBeVisible();
        await expect(page.getByText("Formule : Formule actuelle", { exact: true }), "unreadable plan remains a locked recorded value").toBeVisible();
        await expect(page.getByLabel("Date de début", { exact: true }), "start date is locked").toHaveAttribute("readonly", "");
        await expect(page.getByLabel("Date de fin", { exact: true }), "end date is locked").toHaveAttribute("readonly", "");
        await expect(page.getByLabel("Formule", { exact: true }), "plan is not editable").toHaveCount(0);
      });
      await test.step("change only recorded status and verify the persisted agreement", async () => {
        await page.getByLabel("Statut enregistré", { exact: true }).selectOption("suspended");
        await page.getByRole("button", { name: "Enregistrer l’abonnement", exact: true }).click();
        await expect(page, "status save returns to the scoped membership detail").toHaveURL(`${LOCAL_WEB_URL}/dashboard/memberships/${membershipId}?organization=${organizationId}`, { timeout: 30_000 });
        await expect(page.getByText("Statut enregistré : Suspendu.", { exact: true }), "detail shows updated recorded status").toBeVisible();
        await page.reload();
        await expect(page.getByText("Statut enregistré : Suspendu.", { exact: true }), "status remains after reload").toBeVisible();
        const rows = acceptance.harness.queryRows(`SELECT status::text AS status, membership_plan_id::text AS plan_id, start_date::text AS start_date, end_date::text AS end_date FROM app.memberships WHERE id = '${membershipId}'`);
        expect(rows, "updated membership remains stored once").toHaveLength(1);
        expect(rows[0]?.status, "recorded status is persisted").toBe("suspended");
        expect(rows[0]?.plan_id, "locked plan remains unchanged").toBe(planId);
        expect(rows[0]?.start_date, "locked start date remains unchanged").toBe(start);
        expect(rows[0]?.end_date, "locked end date remains unchanged").toBe(end);
      });
    });
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.membership_periods WHERE membership_id = '${membershipId}';
      DELETE FROM app.memberships WHERE id = '${membershipId}';
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});
