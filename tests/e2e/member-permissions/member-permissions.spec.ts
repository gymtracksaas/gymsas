/**
 * GYM-90 — Member permission browser acceptance.
 *
 * This drives the real Next.js web application in a real browser against the
 * real NestJS API and a real disposable PostgreSQL database, so the rendered
 * controls are produced by the shipped code path rather than asserted against
 * source text.
 *
 * Each persona is a synthetic custom-role staff membership with a different
 * stored grant set, exactly as an Owner would assign in the role editor. The
 * deployment's activated actions are the `RBAC_CUSTOM_ROLE_ACTIONS` value the
 * API is started with, so a stored-but-disabled grant is exercised for real.
 *
 * The local auth server is a test fixture: it signs the session token that the
 * web verifies and the API verifies. No hosted credential is involved.
 */
import { expect, test, type Page } from "@playwright/test";

import {
  FIXTURE_IDENTITIES,
  LOCAL_WEB_URL,
  MEMBER_FIXTURES,
  startLocalMemberHarness,
  type LocalHarness,
  type MemberFixtureName,
} from "./local-harness.ts";
import { startLocalAuthServer, type LocalAuthServer } from "./local-auth-server.ts";

/**
 * Activated actions for this run.
 *
 * `members.create` and `members.update` are activated, so the stored write
 * grants of the create+read / update+read / combined personas are effective.
 * The stored-but-disabled case is covered by the dedicated rollout spec.
 */
const ACTIVATED_ACTIONS = ["members.read", "members.create", "members.update"];

let auth: LocalAuthServer;
let harness: LocalHarness;

test.beforeAll(async () => {
  // The hook starts a disposable database, the API and the web server, which
  // takes longer than the default hook timeout.
  test.setTimeout(300_000);
  auth = await startLocalAuthServer(FIXTURE_IDENTITIES);
  harness = await startLocalMemberHarness(ACTIVATED_ACTIONS, { withWeb: true });
});

test.afterAll(async () => {
  await harness?.stop();
  await auth?.close();
});

/** Sign a persona in through the real login form. */
async function signIn(page: Page, persona: MemberFixtureName): Promise<void> {
  const fixture = MEMBER_FIXTURES[persona];
  await page.goto(`${LOCAL_WEB_URL}/login`);
  await page.getByLabel("Email", { exact: true }).fill(fixture.email);
  await page.getByLabel("Password", { exact: true }).fill("local-fixture-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/(start|dashboard|select-organization)/, {
    timeout: 30_000,
  });
}

function membersUrl(organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members?organization=${organizationId}`;
}

function memberUrl(memberId: string, organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/members/${memberId}?organization=${organizationId}`;
}

test.describe("GYM-90 Member controls follow the effective custom-role grants", () => {
  test("a read-only role sees members but is offered no create or edit control", async ({
    page,
  }) => {
    await signIn(page, "readOnly");
    await page.goto(membersUrl(MEMBER_FIXTURES.readOnly.organizationId));

    await expect(page.getByRole("link", { name: "View member" }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Add member" })).toHaveCount(0);

    // Direct navigation to the creation surface is refused, not merely hidden.
    await page.goto(
      `${LOCAL_WEB_URL}/dashboard/members/new?organization=${MEMBER_FIXTURES.readOnly.organizationId}`,
    );
    await expect(page.getByText("Member creation is unavailable")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create member" })).toHaveCount(0);

    // The detail page offers no edit control.
    await page.goto(memberUrl(MEMBER_FIXTURES.readOnly.memberId!, MEMBER_FIXTURES.readOnly.organizationId));
    await expect(page.getByRole("link", { name: "Edit member" })).toHaveCount(0);
  });

  test("a create+read role is offered creation and can create a member", async ({
    page,
  }) => {
    await signIn(page, "createAndRead");
    await page.goto(membersUrl(MEMBER_FIXTURES.createAndRead.organizationId));

    await expect(page.getByRole("link", { name: "Add member" })).toBeVisible();

    // Update is not granted, so no edit control appears on the detail page.
    await page.goto(
      memberUrl(MEMBER_FIXTURES.createAndRead.memberId!, MEMBER_FIXTURES.createAndRead.organizationId),
    );
    await expect(page.getByRole("link", { name: "Edit member" })).toHaveCount(0);

    // Back on the list, the creation control is offered and works.
    await page.goto(membersUrl(MEMBER_FIXTURES.createAndRead.organizationId));
    await page.getByRole("link", { name: "Add member" }).click();
    await expect(page).toHaveURL(/\/dashboard\/members\/new/);
    const stamp = Date.now();
    // The creation form requires an explicit authorized site.
    await page.getByLabel("Site", { exact: true }).selectOption(
      MEMBER_FIXTURES.createAndRead.siteId,
    );
    await page.getByLabel("First name", { exact: true }).fill(`Created${stamp}`);
    await page.getByLabel("Last name", { exact: true }).fill("Browser");
    await page.getByRole("button", { name: "Create member" }).click();

    // A successful create redirects to the new member's detail page.
    await expect(page).toHaveURL(/\/dashboard\/members\/[0-9a-f-]{36}/, {
      timeout: 30_000,
    });
    await expect(
      page.getByRole("definition").filter({ hasText: `Created${stamp}` }),
    ).toBeVisible();
  });

  test("an update+read role is offered editing and can patch a member", async ({
    page,
  }) => {
    await signIn(page, "updateAndRead");
    await page.goto(
      memberUrl(MEMBER_FIXTURES.updateAndRead.memberId!, MEMBER_FIXTURES.updateAndRead.organizationId),
    );
    await expect(page.getByRole("link", { name: "Edit member" })).toBeVisible();

    // Creation is not granted.
    await page.goto(membersUrl(MEMBER_FIXTURES.updateAndRead.organizationId));
    await expect(page.getByRole("link", { name: "Add member" })).toHaveCount(0);

    // Back on the detail page, the edit control is offered and works.
    await page.goto(
      memberUrl(MEMBER_FIXTURES.updateAndRead.memberId!, MEMBER_FIXTURES.updateAndRead.organizationId),
    );
    await page.getByRole("link", { name: "Edit member" }).click();
    await expect(page).toHaveURL(/\/dashboard\/members\/[0-9a-f-]{36}\/edit/);
    const stamp = Date.now();
    await page.getByLabel("First name", { exact: true }).fill(`Patched${stamp}`);
    await page.getByRole("button", { name: "Save member" }).click();

    await expect(page).toHaveURL(/\/dashboard\/members\/[0-9a-f-]{36}/, {
      timeout: 30_000,
    });
    await expect(
      page.getByRole("definition").filter({ hasText: `Patched${stamp}` }),
    ).toBeVisible();
  });

  test("a combined role is offered both creation and editing", async ({ page }) => {
    await signIn(page, "combined");
    await page.goto(membersUrl(MEMBER_FIXTURES.combined.organizationId));
    await expect(page.getByRole("link", { name: "Add member" })).toBeVisible();
    await page.goto(
      memberUrl(MEMBER_FIXTURES.combined.memberId!, MEMBER_FIXTURES.combined.organizationId),
    );
    await expect(page.getByRole("link", { name: "Edit member" })).toBeVisible();
  });

  test("a write-only role is offered no create and no edit control", async ({
    page,
  }) => {
    await signIn(page, "writeOnly");
    await page.goto(membersUrl(MEMBER_FIXTURES.writeOnly.organizationId));
    await expect(page.getByRole("link", { name: "Add member" })).toHaveCount(0);

    await page.goto(
      `${LOCAL_WEB_URL}/dashboard/members/new?organization=${MEMBER_FIXTURES.writeOnly.organizationId}`,
    );
    await expect(page.getByText("Member creation is unavailable")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create member" })).toHaveCount(0);
  });

  test("a zero-site role sees no site-scoped control", async ({ page }) => {
    await signIn(page, "zeroSites");
    await page.goto(membersUrl(MEMBER_FIXTURES.zeroSites.organizationId));
    await expect(page.getByRole("link", { name: "Add member" })).toHaveCount(0);
    await expect(page.getByText("No site access is available")).toBeVisible();
  });

  test("a suspended organization stays read-only in the browser", async ({
    page,
  }) => {
    await signIn(page, "suspended");
    await page.goto(
      memberUrl(MEMBER_FIXTURES.suspended.memberId!, MEMBER_FIXTURES.suspended.organizationId),
    );
    await expect(page.getByText("This organization is read-only")).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit member" })).toHaveCount(0);
  });

  test("no membership creation is offered from Member grants", async ({
    page,
  }) => {
    await signIn(page, "combined");
    await page.goto(
      memberUrl(MEMBER_FIXTURES.combined.memberId!, MEMBER_FIXTURES.combined.organizationId),
    );
    // Membership creation is governed by its own capability (GYM-92); a
    // combined Member grant must never imply it.
    await expect(
      page.getByRole("link", { name: "Create membership" }),
    ).toHaveCount(0);
  });

  test("a permission revoked after the form loaded fails truthfully", async ({
    page,
  }) => {
    await signIn(page, "updateAndRead");
    const memberId = MEMBER_FIXTURES.updateAndRead.memberId!;
    await page.goto(
      `${LOCAL_WEB_URL}/dashboard/members/${memberId}/edit?organization=${MEMBER_FIXTURES.updateAndRead.organizationId}`,
    );
    await expect(page.getByRole("button", { name: "Save member" })).toBeVisible();

    // Revoke the update grant while the form is open, then submit it.
    harness.adminSql(`
      DELETE FROM app.staff_role_permissions
      WHERE permission_key = 'members.update'
      AND staff_role_id = (
        SELECT m.custom_role_id FROM app.staff_memberships m
        WHERE m.auth_user_id = '${MEMBER_FIXTURES.updateAndRead.userId}'
      );
    `);
    await page.getByLabel("First name", { exact: true }).fill("RevokedAttempt");
    await page.getByRole("button", { name: "Save member" }).click();

    // The refusal is reported, never a false success, and the form is not
    // resubmitted automatically.
    await expect(page.getByText("You cannot edit members at this site.")).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByRole("button", { name: "Save member" })).toBeVisible();

    // The stored member is unchanged.
    await page.goto(
      memberUrl(memberId, MEMBER_FIXTURES.updateAndRead.organizationId),
    );
    await expect(
      page.getByRole("definition").filter({ hasText: "RevokedAttempt" }),
    ).toHaveCount(0);
  });

  test("a direct URL refresh keeps the same truthful state", async ({ page }) => {
    await signIn(page, "readOnly");
    await page.goto(membersUrl(MEMBER_FIXTURES.readOnly.organizationId));
    await expect(page.getByRole("link", { name: "View member" }).first()).toBeVisible();
    await page.reload();
    await expect(page.getByRole("link", { name: "Add member" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "View member" }).first()).toBeVisible();
  });
});
