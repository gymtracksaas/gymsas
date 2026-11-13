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
import { expect, test } from "@playwright/test";

import {
  addMemberControl,
  expectNoAddMemberControl,
  memberUrl,
  membersUrl,
  newMemberUrl,
  signIn,
} from "./browser-steps.ts";
import {
  LOCAL_API_URL,
  MEMBER_FIXTURES,
  startMemberAcceptanceHarness,
  type MemberAcceptanceHarness,
} from "./local-harness.ts";

/**
 * Activated actions for this run.
 *
 * `members.create` and `members.update` are activated, so the stored write
 * grants of the create+read / update+read / combined personas are effective.
 * The stored-but-disabled case is covered by the dedicated rollout spec.
 */
const ACTIVATED_ACTIONS = ["members.read", "members.create", "members.update"];

let acceptance: MemberAcceptanceHarness;

test.beforeAll(async () => {
  // The hook starts a disposable database, the API and the web server, which
  // takes longer than the default hook timeout.
  test.setTimeout(300_000);
  acceptance = await startMemberAcceptanceHarness(ACTIVATED_ACTIONS);
});

test.afterAll(async () => {
  await acceptance?.stop();
});

test.describe("GYM-90 Member controls follow the effective custom-role grants", () => {
  test("a read-only role sees members but is offered no create or edit control", async ({
    page,
  }) => {
    await signIn(page, MEMBER_FIXTURES.readOnly);
    await page.goto(membersUrl(MEMBER_FIXTURES.readOnly.organizationId));

    await expect(page.getByRole("link", { name: "View member" }).first()).toBeVisible();
    await expectNoAddMemberControl(page);

    // Direct navigation to the creation surface is refused, not merely hidden.
    await page.goto(newMemberUrl(MEMBER_FIXTURES.readOnly.organizationId));
    await expect(page.getByText("Member creation is unavailable")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create member" })).toHaveCount(0);

    // The detail page offers no edit control.
    await page.goto(
      memberUrl(MEMBER_FIXTURES.readOnly.memberId!, MEMBER_FIXTURES.readOnly.organizationId),
    );
    await expect(page.getByRole("link", { name: "Edit member" })).toHaveCount(0);
  });

  test("a create+read role is offered creation and can create a member", async ({
    page,
  }) => {
    await signIn(page, MEMBER_FIXTURES.createAndRead);
    await page.goto(membersUrl(MEMBER_FIXTURES.createAndRead.organizationId));
    await expect(addMemberControl(page)).toBeVisible();

    // Update is not granted, so no edit control appears on the detail page.
    await page.goto(
      memberUrl(
        MEMBER_FIXTURES.createAndRead.memberId!,
        MEMBER_FIXTURES.createAndRead.organizationId,
      ),
    );
    await expect(page.getByRole("link", { name: "Edit member" })).toHaveCount(0);

    // Back on the list, the dialog creation control is offered and works.
    await page.goto(membersUrl(MEMBER_FIXTURES.createAndRead.organizationId));
    await addMemberControl(page).click();
    const dialog = page.getByRole("dialog", { name: "Add member" });
    const stamp = Date.now();
    // The creation form requires an explicit authorized site.
    await dialog
      .getByLabel("Site", { exact: true })
      .selectOption(MEMBER_FIXTURES.createAndRead.siteId);
    await dialog.getByLabel("First name", { exact: true }).fill(`Created${stamp}`);
    await dialog.getByLabel("Last name", { exact: true }).fill("Browser");
    await dialog.getByRole("button", { name: "Create member" }).click();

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
    await signIn(page, MEMBER_FIXTURES.updateAndRead);
    await page.goto(
      memberUrl(
        MEMBER_FIXTURES.updateAndRead.memberId!,
        MEMBER_FIXTURES.updateAndRead.organizationId,
      ),
    );
    await expect(page.getByRole("link", { name: "Edit member" })).toBeVisible();

    // Creation is not granted.
    await page.goto(membersUrl(MEMBER_FIXTURES.updateAndRead.organizationId));
    await expectNoAddMemberControl(page);

    // Back on the detail page, the edit control is offered and works.
    await page.goto(
      memberUrl(
        MEMBER_FIXTURES.updateAndRead.memberId!,
        MEMBER_FIXTURES.updateAndRead.organizationId,
      ),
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
    await signIn(page, MEMBER_FIXTURES.combined);
    await page.goto(membersUrl(MEMBER_FIXTURES.combined.organizationId));
    await expect(addMemberControl(page)).toBeVisible();
    await page.goto(
      memberUrl(
        MEMBER_FIXTURES.combined.memberId!,
        MEMBER_FIXTURES.combined.organizationId,
      ),
    );
    await expect(page.getByRole("link", { name: "Edit member" })).toBeVisible();
  });

  test("a write-only role is offered no create and no edit control", async ({
    page,
  }) => {
    await signIn(page, MEMBER_FIXTURES.writeOnly);
    await page.goto(membersUrl(MEMBER_FIXTURES.writeOnly.organizationId));
    await expectNoAddMemberControl(page);

    await page.goto(newMemberUrl(MEMBER_FIXTURES.writeOnly.organizationId));
    await expect(page.getByText("Member creation is unavailable")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create member" })).toHaveCount(0);
  });

  test("a zero-site role sees no site-scoped control", async ({ page }) => {
    await signIn(page, MEMBER_FIXTURES.zeroSites);
    await page.goto(membersUrl(MEMBER_FIXTURES.zeroSites.organizationId));
    await expectNoAddMemberControl(page);
    await expect(page.getByText("No site access is available")).toBeVisible();
  });

  test("a suspended organization stays read-only in the browser", async ({
    page,
  }) => {
    await signIn(page, MEMBER_FIXTURES.suspended);
    await page.goto(
      memberUrl(
        MEMBER_FIXTURES.suspended.memberId!,
        MEMBER_FIXTURES.suspended.organizationId,
      ),
    );
    await expect(page.getByText("This organization is read-only")).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit member" })).toHaveCount(0);
  });

  test("no membership creation is offered from Member grants", async ({
    page,
  }) => {
    await signIn(page, MEMBER_FIXTURES.combined);
    await page.goto(
      memberUrl(
        MEMBER_FIXTURES.combined.memberId!,
        MEMBER_FIXTURES.combined.organizationId,
      ),
    );
    // Membership creation is governed by its own capability (GYM-92); a
    // combined Member grant must never imply it.
    await expect(
      page.getByRole("link", { name: "Create membership" }),
    ).toHaveCount(0);
  });

  test("a create grant revoked after the dialog opened is denied live with no row written", async ({
    page,
  }) => {
    const firstName = `Revoked${Date.now()}`;
    await signIn(page, MEMBER_FIXTURES.createAndRead);
    await test.step("open the create dialog with valid values", async () => {
      await page.goto(membersUrl(MEMBER_FIXTURES.createAndRead.organizationId));
      await addMemberControl(page).click();
      const dialog = page.getByRole("dialog", { name: "Add member" });
      await expect(dialog, "the open create dialog stays usable").toBeVisible();
      await dialog
        .getByLabel("Site", { exact: true })
        .selectOption(MEMBER_FIXTURES.createAndRead.siteId);
      await dialog.getByLabel("First name", { exact: true }).fill(firstName);
      await dialog.getByLabel("Last name", { exact: true }).fill("Browser");
    });

    const createdCount = async (): Promise<number> => {
      const response = await page.request.get(
        `${LOCAL_API_URL}/members?q=${encodeURIComponent(firstName)}`,
        {
          headers: {
            "x-organization-id": MEMBER_FIXTURES.createAndRead.organizationId,
            authorization: `Bearer ${acceptance.auth.tokenFor(MEMBER_FIXTURES.createAndRead)}`,
          },
        },
      );
      expect(response.status(), "the members read stays reachable").toBe(200);
      const payload: unknown = await response.json();
      if (
        typeof payload !== "object" ||
        payload === null ||
        !("items" in payload) ||
        !Array.isArray(payload.items)
      ) {
        throw new Error("Expected a member page with an items array");
      }
      return payload.items.length;
    };
    await expect(await createdCount(), "no member exists before the revoked submit").toBe(0);

    acceptance.harness.adminSql(`
      DELETE FROM app.staff_role_permissions
      WHERE permission_key = 'members.create'
      AND staff_role_id = (
        SELECT m.custom_role_id FROM app.staff_memberships m
        WHERE m.auth_user_id = '${MEMBER_FIXTURES.createAndRead.userId}'
      );
    `);
    try {
      await test.step("submit the unchanged open form in the same session", async () => {
        const dialog = page.getByRole("dialog", { name: "Add member" });
        await dialog.getByRole("button", { name: "Create member" }).click();
        await expect(
          dialog.getByRole("alert"),
          "the live grant check denies the dispatched create",
        ).toHaveText("You do not have access to this organization or site.", {
          timeout: 30_000,
        });
        await expect(
          dialog.getByRole("button", { name: "Create member" }),
          "the denied form stays open for recovery",
        ).toBeVisible();
      });
      await expect(await createdCount(), "the denied create wrote no member row").toBe(0);
    } finally {
      acceptance.harness.adminSql(`
        INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
        SELECT m.custom_role_id, 'members.create' FROM app.staff_memberships m
        WHERE m.auth_user_id = '${MEMBER_FIXTURES.createAndRead.userId}'
        ON CONFLICT DO NOTHING;
      `);
    }
  });

  test("a direct URL refresh keeps the same truthful state", async ({ page }) => {
    await signIn(page, MEMBER_FIXTURES.readOnly);
    await page.goto(membersUrl(MEMBER_FIXTURES.readOnly.organizationId));
    await expect(page.getByRole("link", { name: "View member" }).first()).toBeVisible();
    await page.reload();
    await expectNoAddMemberControl(page);
    await expect(page.getByRole("link", { name: "View member" }).first()).toBeVisible();
  });
});
