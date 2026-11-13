import type { BrowserContext, Page } from "@playwright/test";

import { expect, test } from "./journey-fixtures.ts";
import { JOURNEY_FIXTURES, type MemberAcceptanceHarness } from "./local-harness.ts";

type Applicant = {
  fullName: string;
  email: string;
  phone: string;
  gymName: string;
};

let applicantSequence = 0;

function uniqueApplicant(stem: string): Applicant {
  applicantSequence += 1;
  const tag = `${Date.now()}-${applicantSequence}`;
  return {
    fullName: `Salma ${stem} ${tag}`,
    email: `onboarding.${stem}.${tag}@example.invalid`,
    phone: "+212612345678",
    gymName: `Atlas ${stem} ${tag}`,
  };
}

const FIXTURE_PASSWORD = "local-fixture-password";

function rowField(row: Record<string, unknown> | undefined, key: string): unknown {
  if (!row || !(key in row)) throw new Error(`expected database row field: ${key}`);
  return row[key];
}

function asString(value: unknown, key: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`expected non-empty string field: ${key}`);
  }
  return value;
}

function asInt(value: unknown, key: string): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(parsed)) throw new Error(`expected integer field: ${key}`);
  return parsed;
}

async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page, "sign-in reaches a post-authentication route").toHaveURL(
    /\/(start|dashboard|admin|select-organization)(?:\?|$)/,
    { timeout: 30_000 },
  );
}

async function submitDemoRequest(page: Page, applicant: Applicant): Promise<void> {
  await page.goto("/book-demo");
  await page.getByLabel("Nom complet").fill(applicant.fullName);
  await page.getByLabel("Adresse e-mail").fill(applicant.email);
  await page.getByLabel("Téléphone").fill(applicant.phone);
  await page.getByLabel("Nom de la salle").fill(applicant.gymName);
  await page.getByRole("button", { name: "Envoyer ma demande" }).click();
  const receipt = page.getByRole("heading", { name: "Nous avons bien reçu votre demande" });
  await expect(receipt, "a valid submission shows the review receipt").toBeVisible();
  await expect(receipt, "the receipt takes keyboard focus").toBeFocused();
  await expect(page.getByRole("status"), "the receipt names the sent request").toContainText(
    "Demande envoyée",
  );
}

async function openApplication(page: Page, email: string): Promise<void> {
  await page.goto("/admin/applications");
  const row = page.getByRole("row", { name: new RegExp(email.replace(/\./g, "\\.")) });
  await expect(row.getByText("Pending review"), "the queue lists the new request as pending").toBeVisible();
  await row.getByRole("link", { name: "Review" }).click();
  await expect(page.getByRole("heading", { name: "Application", exact: true })).toBeVisible();
}

function detailsSection(page: Page) {
  return page.locator("section", { has: page.getByRole("heading", { name: "Application details" }) });
}

async function deliveredCount(
  acceptance: MemberAcceptanceHarness,
  email: string,
): Promise<number> {
  return acceptance.mail.messages().filter((message) => message.to.includes(email)).length;
}

async function waitForCredentialMail(
  acceptance: MemberAcceptanceHarness,
  email: string,
  expected: number,
): Promise<void> {
  await expect.poll(async () => deliveredCount(acceptance, email), {
    message: "the owner credential mail is delivered",
    timeout: 30_000,
  }).toBe(expected);
}

async function applicationIdFor(
  acceptance: MemberAcceptanceHarness,
  email: string,
): Promise<string> {
  const rows = acceptance.harness.queryRows(
    `SELECT id FROM private.demo_requests WHERE email = '${email}'`,
  );
  return asString(rowField(rows[0], "id"), "id");
}

async function organizationIdFor(
  acceptance: MemberAcceptanceHarness,
  applicationId: string,
): Promise<string> {
  const rows = acceptance.harness.queryRows(
    `SELECT organization_id AS "organizationId" FROM private.provisioning_operations WHERE application_id = '${applicationId}'`,
  );
  return asString(rowField(rows[0], "organizationId"), "organizationId");
}

async function siteCountFor(
  acceptance: MemberAcceptanceHarness,
  organizationId: string,
): Promise<number> {
  const rows = acceptance.harness.queryRows(
    `SELECT count(*) AS "count" FROM app.sites WHERE organization_id = '${organizationId}'`,
  );
  return asInt(rowField(rows[0], "count"), "count");
}

let approvedOwner: { applicant: Applicant; organizationId: string } | undefined;

function requireApprovedOwner(): { applicant: Applicant; organizationId: string } {
  if (!approvedOwner) throw new Error("the approval scenario must run before the owner scenario");
  return approvedOwner;
}

test.describe("admin onboarding from public demo request to owner workspace", () => {
  test("a public demo submission reaches the admin queue as pending", async ({
    acceptance,
    page,
  }) => {
    const applicant = uniqueApplicant("queue");

    await test.step("submit the public form without interception", async () => {
      await submitDemoRequest(page, applicant);
    });

    await test.step("review the pending request as platform admin", async () => {
      await signIn(page, JOURNEY_FIXTURES.platformAdmin.email, FIXTURE_PASSWORD);
      await openApplication(page, applicant.email);
      await expect(page.getByText(applicant.fullName)).toBeVisible();
      await expect(page.getByText(applicant.gymName)).toBeVisible();
      await expect(detailsSection(page).getByText("Pending review", { exact: true })).toBeVisible();
    });

    await test.step("confirm the stored pending row", async () => {
      const rows = acceptance.harness.queryRows(
        `SELECT status, decision_version AS "decisionVersion" FROM private.demo_requests WHERE email = '${applicant.email}'`,
      );
      if (asString(rowField(rows[0], "status"), "status") !== "pending") {
        throw new Error("expected the demo request to stay pending");
      }
      if (asInt(rowField(rows[0], "decisionVersion"), "decisionVersion") !== 0) {
        throw new Error("expected the undecided request to keep version 0");
      }
    });
  });

  test("pending approval previews without deciding, then confirm provisions one organization and owner", async ({
    acceptance,
    page,
  }) => {
    const applicant = uniqueApplicant("approve");

    await test.step("submit and open the pending application", async () => {
      await submitDemoRequest(page, applicant);
      await signIn(page, JOURNEY_FIXTURES.platformAdmin.email, FIXTURE_PASSWORD);
      await openApplication(page, applicant.email);
    });

    await test.step("preview the approval without deciding", async () => {
      await page.getByRole("button", { name: "Approve application" }).click();
      const confirmation = page.getByRole("group", { name: "Confirm approval" });
      await expect(confirmation, "approval needs a deliberate confirmation").toBeVisible();
      await expect(
        detailsSection(page).getByText("Pending review", { exact: true }),
        "the preview sends no decision",
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Confirm approval" }),
        "the confirmation takes keyboard focus",
      ).toBeFocused();
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(confirmation, "cancel leaves no confirmation open").toHaveCount(0);
      await expect(
        detailsSection(page).getByText("Pending review", { exact: true }),
        "cancel leaves the request pending",
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Approve application" }),
        "cancel restores focus to the approval trigger",
      ).toBeFocused();
      const rows = acceptance.harness.queryRows(
        `SELECT status FROM private.demo_requests WHERE email = '${applicant.email}'`,
      );
      if (asString(rowField(rows[0], "status"), "status") !== "pending") {
        throw new Error("cancel must not decide the application");
      }
    });

    await test.step("confirm the approval and verify the provisioned records", async () => {
      await page.getByRole("button", { name: "Approve application" }).click();
      await page.getByRole("button", { name: "Confirm approval" }).click();
      await expect(
        detailsSection(page).getByText("Approved", { exact: true }),
        "the stored decision is approved",
        { timeout: 30_000 },
      ).toBeVisible();
      await expect(
        page.getByText(
          "Provisioning complete. The gym and its protected Owner exist, and the gym has no site yet.",
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Owner credential onboarding" }),
      ).toBeVisible();
      await expect(
        page.getByText(
          "This application is already decided. Its decision state and audit trail are final.",
        ),
      ).toBeVisible();

      const applicationId = await applicationIdFor(acceptance, applicant.email);
      const organizationId = await organizationIdFor(acceptance, applicationId);
      const organizations = acceptance.harness.queryRows(
        `SELECT name, status FROM app.organizations WHERE id = '${organizationId}'`,
      );
      if (asString(rowField(organizations[0], "name"), "name") !== applicant.gymName) {
        throw new Error("expected the organization to carry the requested gym name");
      }
      if (asString(rowField(organizations[0], "status"), "status") !== "provisioning") {
        throw new Error("expected the new organization to stay in provisioning");
      }
      const memberships = acceptance.harness.queryRows(
        `SELECT auth_user_id AS "authUserId", role, revoked_at AS "revokedAt" FROM app.staff_memberships WHERE organization_id = '${organizationId}'`,
      );
      if (memberships.length !== 1) throw new Error("expected exactly one protected owner");
      if (asString(rowField(memberships[0], "role"), "role") !== "owner") {
        throw new Error("expected the provisioned membership to be the owner");
      }
      if (rowField(memberships[0], "revokedAt") !== null) {
        throw new Error("expected the provisioned owner to stay active");
      }
      if ((await siteCountFor(acceptance, organizationId)) !== 0) {
        throw new Error("expected approval to provision zero sites");
      }
      const decisions = acceptance.harness.queryRows(
        `SELECT decided_by_auth_user_id AS "decidedBy" FROM private.demo_requests WHERE id = '${applicationId}'`,
      );
      if (
        asString(rowField(decisions[0], "decidedBy"), "decidedBy") !==
        JOURNEY_FIXTURES.platformAdmin.userId
      ) {
        throw new Error("expected the deciding admin to be recorded");
      }
      approvedOwner = { applicant, organizationId };
    });
  });

  test("a confirmed rejection persists and removes both decision controls", async ({
    acceptance,
    page,
  }) => {
    const applicant = uniqueApplicant("reject");

    await test.step("submit and open the pending application", async () => {
      await submitDemoRequest(page, applicant);
      await signIn(page, JOURNEY_FIXTURES.platformAdmin.email, FIXTURE_PASSWORD);
      await openApplication(page, applicant.email);
    });

    await test.step("confirm the rejection", async () => {
      await page.getByRole("button", { name: "Reject application" }).click();
      await expect(page.getByRole("group", { name: "Confirm rejection" })).toBeVisible();
      await page.getByRole("button", { name: "Confirm rejection" }).click();
      await expect(
        detailsSection(page).getByText("Rejected", { exact: true }),
        "the stored decision is rejected",
        { timeout: 30_000 },
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Reject application" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Approve application" })).toHaveCount(0);
      await expect(
        page.getByText(
          "This application is already decided. Its decision state and audit trail are final.",
        ),
      ).toBeVisible();
    });

    await test.step("confirm the stored rejected state", async () => {
      const rows = acceptance.harness.queryRows(
        `SELECT status FROM private.demo_requests WHERE email = '${applicant.email}'`,
      );
      if (asString(rowField(rows[0], "status"), "status") !== "rejected") {
        throw new Error("expected the demo request to stay rejected");
      }
    });
  });

  test("a stale rejection decision conflicts and recovers to the stored rejection", async ({
    browser,
  }) => {
    const applicant = uniqueApplicant("stale");
    const first: BrowserContext = await browser.newContext();
    const second: BrowserContext = await browser.newContext();
    const firstPage = await first.newPage();
    const secondPage = await second.newPage();
    try {
      await test.step("hold the pending decision open in the first session", async () => {
        await submitDemoRequest(firstPage, applicant);
        await signIn(firstPage, JOURNEY_FIXTURES.platformAdmin.email, FIXTURE_PASSWORD);
        await openApplication(firstPage, applicant.email);
      });

      await test.step("decide the same application in the second session", async () => {
        await signIn(secondPage, JOURNEY_FIXTURES.platformAdmin.email, FIXTURE_PASSWORD);
        await openApplication(secondPage, applicant.email);
        await secondPage.getByRole("button", { name: "Reject application" }).click();
        await secondPage.getByRole("button", { name: "Confirm rejection" }).click();
        await expect(
          secondPage.getByRole("group", { name: "Confirm rejection" }),
          "the decided application closes its confirmation",
          { timeout: 30_000 },
        ).toHaveCount(0);
      });

      await test.step("confirm the stale decision and read the stored state", async () => {
        await firstPage.getByRole("button", { name: "Reject application" }).click();
        await firstPage.getByRole("button", { name: "Confirm rejection" }).click();
        await expect(
          firstPage.getByText(/already decided/),
          "a stale decision reports the stored decision",
          { timeout: 30_000 },
        ).toBeVisible();
        await expect(
          detailsSection(firstPage).getByText("Rejected", { exact: true }),
          "the stored rejection is re-read",
        ).toBeVisible();
        await expect(firstPage.getByRole("button", { name: "Reject application" })).toHaveCount(0);
        await expect(firstPage.getByRole("button", { name: "Approve application" })).toHaveCount(0);
      });
    } finally {
      await first.close();
      await second.close();
    }
  });

  test("an explicit credential reissue supersedes the first temporary credential", async ({
    acceptance,
    browser,
  }) => {
    const applicant = uniqueApplicant("reissue");
    const adminContext: BrowserContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    try {
      await test.step("approve the application", async () => {
        await submitDemoRequest(adminPage, applicant);
        await signIn(adminPage, JOURNEY_FIXTURES.platformAdmin.email, FIXTURE_PASSWORD);
        await openApplication(adminPage, applicant.email);
        await adminPage.getByRole("button", { name: "Approve application" }).click();
        await adminPage.getByRole("button", { name: "Confirm approval" }).click();
        await expect(
          detailsSection(adminPage).getByText("Approved", { exact: true }),
          { timeout: 30_000 },
        ).toBeVisible();
      });

      await test.step("reissue the owner credential", async () => {
        await waitForCredentialMail(acceptance, applicant.email, 1);
        const delivery = adminPage.locator("section", {
          has: adminPage.getByRole("heading", { name: "Owner credential onboarding" }),
        });
        await adminPage.getByRole("button", { name: "Issue a new temporary credential" }).click();
        await expect(
          adminPage.getByText("A new credential attempt was recorded."),
          { timeout: 30_000 },
        ).toBeVisible();
        await expect(delivery.getByText("2", { exact: true })).toBeVisible();
        await waitForCredentialMail(acceptance, applicant.email, 2);
        const gates = acceptance.harness.queryRows(
          `SELECT generation, state FROM private.credential_gates WHERE auth_user_id = (SELECT auth_user_id FROM app.staff_memberships WHERE organization_id = (SELECT organization_id FROM private.provisioning_operations WHERE application_id = (SELECT id FROM private.demo_requests WHERE email = '${applicant.email}')))`,
        );
        if (asInt(rowField(gates[0], "generation"), "generation") !== 2) {
          throw new Error("expected the reissue to advance the credential generation");
        }
      });

      await test.step("sign in with the current credential only", async () => {
        const currentPassword = acceptance.mail.credentialFor(applicant.email);
        const ownerContext: BrowserContext = await browser.newContext();
        const ownerPage = await ownerContext.newPage();
        try {
          await signIn(ownerPage, applicant.email, currentPassword);
          await expect(
            ownerPage.getByRole("heading", { name: "Credential onboarding" }),
            { timeout: 30_000 },
          ).toBeVisible();
        } finally {
          await ownerContext.close();
        }
      });
    } finally {
      await adminContext.close();
    }
  });

  test("the approved owner completes the password change, first site and dashboard unlock", async ({
    acceptance,
    browser,
  }) => {
    const { applicant, organizationId } = requireApprovedOwner();

    await test.step("receive the provisioned temporary credential", async () => {
      await waitForCredentialMail(acceptance, applicant.email, 1);
    });

    const ownerContext: BrowserContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    try {
      const temporaryPassword = acceptance.mail.credentialFor(applicant.email);
      const replacementPassword = `Owner-Atlas-${Date.now()}!`;

      await test.step("sign in with the provisioned credential", async () => {
        await signIn(ownerPage, applicant.email, temporaryPassword);
        await expect(
          ownerPage.getByRole("heading", { name: "Credential onboarding" }),
          { timeout: 30_000 },
        ).toBeVisible();
      });

      await test.step("change the temporary password", async () => {
        await ownerPage.getByLabel("Current temporary password").fill(temporaryPassword);
        await ownerPage.getByLabel("New password", { exact: true }).fill(replacementPassword);
        await ownerPage.getByLabel("Confirm new password").fill(replacementPassword);
        await ownerPage.getByRole("button", { name: "Change password" }).click();
        await expect(
          ownerPage.getByText("Password changed. Sign in again with your new password."),
          { timeout: 30_000 },
        ).toBeVisible();
      });

      await test.step("re-sign in with the replacement password", async () => {
        await ownerPage.getByRole("link", { name: "Go to sign in" }).click();
        await signIn(ownerPage, applicant.email, replacementPassword);
        await expect(ownerPage, "onboarding continues at first-site setup").toHaveURL(
          /\/onboarding\/first-site/,
          { timeout: 30_000 },
        );
      });

      await test.step("create the first site and open the workspace", async () => {
        await expect(
          ownerPage.getByRole("heading", { name: "Create your first site" }),
        ).toBeVisible();
        await ownerPage.getByLabel("Site name").fill(`Atlas Casa ${Date.now()}`);
        await ownerPage.getByRole("button", { name: "Create first site" }).click();
        await expect(ownerPage, "first site unlocks the dashboard", {
          timeout: 30_000,
        }).toHaveURL(/\/dashboard/);
        const organizations = acceptance.harness.queryRows(
          `SELECT status FROM app.organizations WHERE id = '${organizationId}'`,
        );
        if (asString(rowField(organizations[0], "status"), "status") !== "active") {
          throw new Error("expected first-site setup to activate the organization");
        }
        if ((await siteCountFor(acceptance, organizationId)) !== 1) {
          throw new Error("expected exactly one first site");
        }
      });

      await test.step("reload without recreating the organization or site", async () => {
        const receipts = acceptance.harness.queryRows(
          `SELECT count(*) AS "count" FROM private.owner_first_sites WHERE organization_id = '${organizationId}'`,
        );
        if (asInt(rowField(receipts[0], "count"), "count") !== 1) {
          throw new Error("expected exactly one first-site receipt");
        }
        await ownerPage.reload();
        await expect(ownerPage, "the workspace survives a reload", {
          timeout: 30_000,
        }).toHaveURL(/\/dashboard/);
        await ownerPage.goto("/onboarding/first-site");
        await expect(ownerPage, "completed setup leaves first-site", {
          timeout: 30_000,
        }).toHaveURL(/\/dashboard/);
        if ((await siteCountFor(acceptance, organizationId)) !== 1) {
          throw new Error("expected the reload to create no additional site");
        }
      });
    } finally {
      await ownerContext.close();
    }
  });

  test("a platform admin without membership cannot open customer data", async ({ page }) => {
    const { organizationId } = requireApprovedOwner();
    await test.step("deny the customer workspace", async () => {
      await signIn(page, JOURNEY_FIXTURES.platformAdmin.email, FIXTURE_PASSWORD);
      await page.goto(`/dashboard/members?organization=${organizationId}`);
      await expect(
        page.getByRole("heading", { name: "Members are unavailable" }),
        "customer data stays closed without membership",
      ).toBeVisible();
      await expect(
        page.getByText("You do not have access to this organization or site."),
      ).toBeVisible();
    });
  });
});
