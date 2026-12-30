import { identityContextOptions } from "./evidence.ts";
import { randomUUID } from "node:crypto";
import type { BrowserContext, Locator, Page } from "@playwright/test";

import { expect, test as journeyTest } from "./journey-fixtures.ts";

const test = journeyTest.extend<{}, { contextRequests: string[]; contextCompletions: Array<{ method: string; path: string; status: number }> }>({
  contextRequests: [[], { scope: "worker" }],
  contextCompletions: [[], { scope: "worker" }],
  webApiResponseStatus: async ({ contextRequests: requests }, use) => {
    await use(({ method, path }) => {
      if (method === "GET" && path.startsWith("/v1/me/context")) requests.push(path);
      return undefined;
    });
  },
  webApiResponseCompletion: async ({ contextCompletions: completions }, use) => {
    await use(({ method, path, status }) => {
      if (method === "GET" && path.startsWith("/v1/me/context")) completions.push({ method, path, status });
    });
  },
});
import { JOURNEY_FIXTURES, LOCAL_API_URL, LOCAL_WEB_URL, type MemberAcceptanceHarness } from "./local-harness.ts";
import { escapeRegExp } from "../escape-regexp.ts";

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(180_000);

type Applicant = {
  fullName: string;
  email: string;
  phone: string;
  gymName: string;
};

function uniqueApplicant(stem: string): Applicant {
  const tag = randomUUID();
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
  await page.getByLabel("E-mail", { exact: true }).fill(email);
  await page.getByLabel("Mot de passe", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
  await expect(page, "sign-in reaches a post-authentication route").toHaveURL(
    ({ pathname }) => /^\/(start|dashboard|admin(?:\/organizations)?|select-organization|onboarding\/first-site)$/.test(pathname),
    { timeout: 30_000 },
  );
}

async function signInAsPlatformAdmin(page: Page): Promise<void> {
  await signIn(page, JOURNEY_FIXTURES.platformAdmin.email, FIXTURE_PASSWORD);
  await expect(page, "platform admin sign-in settles on the organization directory").toHaveURL(
    ({ pathname }) => pathname === "/admin/organizations",
    { timeout: 30_000 },
  );
}

async function submitDemoRequest(page: Page, applicant: Applicant, acceptance: MemberAcceptanceHarness): Promise<void> {
  await test.step("reset the disposable relay quota for this independent submission", async () => {
    acceptance.harness.adminSql("DELETE FROM private.demo_request_rate_limits");
  });
  await page.goto("/free-trial");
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
  const row = page.getByRole("row", { name: new RegExp(escapeRegExp(email)) });
  await expect(row.getByText("Pending review"), "the queue lists the new request as pending").toBeVisible();
  await row.getByRole("link", { name: "Review" }).click();
  await expect(page.getByRole("heading", { name: "Application", exact: true })).toBeVisible();
}

function detailsSection(page: Page) {
  return page.getByRole("region", { name: "Application details", exact: true });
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

const TIMEZONE_ERROR = "Enter a valid time zone name, for example Africa/Casablanca.";

async function expectRefusedTimezone(
  page: Page,
  form: { scope: Locator; zone: Locator; submit: Locator; kept: Locator; keptValue: string; selected: string },
): Promise<void> {
  const attempts = [
    {
      viewport: { width: 1280, height: 720 },
      zone: "Africa/casablanca",
      listed: page.getByRole("option", { name: /^Africa\/Casablanca/ }),
    },
    {
      viewport: { width: 412, height: 915 },
      zone: "+01:00",
      listed: page.getByText(/No time zone matches/).first(),
    },
  ];
  const submitted = form.scope.locator('input[name="timezone"]');
  for (const { viewport, zone, listed } of attempts) {
    await page.setViewportSize(viewport);
    await form.zone.fill(zone);
    await expect(listed, `${zone} leads only to the valid zone or to no match`).toBeVisible();
    await form.zone.press("Escape");
    await expect(form.zone, "unknown text keeps the selected zone").toHaveValue(form.selected);
    await submitted.evaluate((input: HTMLInputElement, value) => { input.value = value; }, zone);
    await form.submit.click();
    await expect(form.zone, `${zone} moves focus to the time zone field`).toBeFocused();
    await expect(form.zone).toHaveAttribute("aria-invalid", "true");
    await expect(form.zone).toHaveAccessibleDescription(new RegExp(escapeRegExp(TIMEZONE_ERROR)));
    await expect(form.scope.getByText(TIMEZONE_ERROR, { exact: true })).toBeVisible();
    await expect(form.kept, "the other entry is kept").toHaveValue(form.keptValue);
  }
  await page.setViewportSize(attempts[0].viewport);
}

async function chooseTimeZone(page: Page, zone: Locator, query: string, option: RegExp): Promise<void> {
  await zone.fill(query);
  await page.getByRole("option", { name: option }).click();
}

test.describe("admin onboarding from public trial request to owner workspace", () => {
  test("a public trial request reaches the admin queue as pending", async ({
    acceptance,
    page,
  }) => {
    const applicant = uniqueApplicant("queue");

    await test.step("submit the public form without interception", async () => {
      await submitDemoRequest(page, applicant, acceptance);
    });

    await test.step("review the pending request as platform admin", async () => {
      await signInAsPlatformAdmin(page);
      await openApplication(page, applicant.email);
      await expect(detailsSection(page).getByText(applicant.fullName, { exact: true }), "the detail identifies the applicant").toBeVisible();
      await expect(detailsSection(page).getByText(applicant.gymName, { exact: true }), "the detail identifies the gym").toBeVisible();
      await expect(detailsSection(page).getByText("Pending review", { exact: true })).toBeVisible();
    });

    await test.step("confirm the stored pending row", async () => {
      const rows = acceptance.harness.queryRows(
        `SELECT status, decision_version AS "decisionVersion" FROM private.demo_requests WHERE email = '${applicant.email}'`,
      );
      expect(asString(rowField(rows[0], "status"), "status"), "expected the demo request to stay pending").toBe("pending");
      expect(asInt(rowField(rows[0], "decisionVersion"), "decisionVersion"), "expected the undecided request to keep version 0").toBe(0);
    });
  });

  test("approval previews then provisions an Owner who changes password and opens the first site", async ({
    acceptance,
    page,
    browser,
    contextRequests,
    contextCompletions,
  }, testInfo) => {
    const applicant = uniqueApplicant("approve");

    await test.step("submit and open the pending application", async () => {
      await submitDemoRequest(page, applicant, acceptance);
      await signInAsPlatformAdmin(page);
      await openApplication(page, applicant.email);
    });

    await test.step("preview the approval without deciding", async () => {
      const decisionQuery = `SELECT status, decision_version FROM private.demo_requests WHERE email = '${applicant.email}'`;
      const before = acceptance.harness.queryRows(decisionQuery);
      expect(before, "the pending application exists before preview").toHaveLength(1);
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
      const rows = acceptance.harness.queryRows(decisionQuery);
      expect(rows, "cancel preserves the observed decision state").toEqual(before);
      expect(asString(rowField(rows[0], "status"), "status"), "cancel must not decide the application").toBe("pending");
    });

    const organizationId = await test.step("confirm the approval and verify the provisioned records", async () => {
      await page.getByRole("button", { name: "Approve application" }).click();
      await page.getByRole("button", { name: "Confirm approval" }).click();
      await expect(
        detailsSection(page).getByText("Approved", { exact: true }),
        "the stored decision is approved",
      ).toBeVisible({ timeout: 30_000 });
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
      expect(organizations, "approval provisions one organization").toHaveLength(1);
      expect(rowField(organizations[0], "name"), "the organization carries the requested gym name").toBe(applicant.gymName);
      expect(asString(rowField(organizations[0], "status"), "status"), "expected the new organization to stay in provisioning").toBe("provisioning");
      const memberships = acceptance.harness.queryRows(
        `SELECT auth_user_id AS "authUserId", role, revoked_at AS "revokedAt" FROM app.staff_memberships WHERE organization_id = '${organizationId}'`,
      );
      expect(memberships, "approval provisions exactly one protected Owner").toHaveLength(1);
      expect(asString(rowField(memberships[0], "role"), "role"), "expected the provisioned membership to be the owner").toBe("owner");
      expect(rowField(memberships[0], "revokedAt"), "the provisioned Owner is active").toBeNull();
      expect(await siteCountFor(acceptance, organizationId), "approval provisions zero sites").toBe(0);
      const decisions = acceptance.harness.queryRows(
        `SELECT decided_by_auth_user_id AS "decidedBy" FROM private.demo_requests WHERE id = '${applicationId}'`,
      );
      expect(asString(rowField(decisions[0], "decidedBy"), "decidedBy"), "the decision records its Admin").toBe(JOURNEY_FIXTURES.platformAdmin.userId);
      return organizationId;
    });

    await test.step("receive the provisioned temporary credential", async () => {
      await waitForCredentialMail(acceptance, applicant.email, 1);
      expect(acceptance.mail.messages().find((message) => message.to.includes(applicant.email))?.subject, "the mail is written for an owner")
        .toMatch(/^Votre espace Gymtrack pour \S.* est prêt$/);
    });

    const ownerContext: BrowserContext = await browser.newContext(identityContextOptions());
    const ownerPage = await ownerContext.newPage();
    try {
      const temporaryPassword = acceptance.mail.credentialFor(applicant.email);
      const replacementPassword = `Owner-Atlas-${Date.now()}!`;

      let temporaryToken: string | undefined;
      await ownerPage.route("**/auth/v1/token?**", async (route) => {
        if (route.request().method() !== "POST") {
          await route.continue();
          return;
        }
        const response = await route.fetch();
        if (response.ok()) {
          temporaryToken = asString((await response.json()).access_token, "access_token");
        }
        await route.fulfill({ response });
      });
      await test.step("sign in with the provisioned credential", async () => {
        await signIn(ownerPage, applicant.email, temporaryPassword);
        await expect(
          ownerPage.getByRole("heading", { name: "Choisissez votre mot de passe" }),
        ).toBeVisible({ timeout: 30_000 });
      });
      await ownerPage.unroute("**/auth/v1/token?**");
      const temporarySessionCookies = await ownerContext.cookies();
      const bearer = asString(temporaryToken, "temporary access token");
      const verifyHotReadDenials = async (status: number, code: string) => {
        for (const path of ["/v1/me/context", "/dashboard-overview"]) {
          const response = await ownerContext.request.get(`${LOCAL_API_URL}${path}`, {
            headers: { Authorization: `Bearer ${bearer}`, "X-Organization-Id": organizationId },
          });
          expect(response.status(), path).toBe(status);
          expect(await response.json(), path).toMatchObject({ code });
        }
      };
      await verifyHotReadDenials(403, "PASSWORD_CHANGE_REQUIRED");

      await test.step("change the temporary password and continue automatically to first-site setup", async () => {
        await ownerPage.getByLabel("Mot de passe temporaire actuel").fill(temporaryPassword);
        await ownerPage.getByLabel("Nouveau mot de passe", { exact: true }).fill(replacementPassword);
        await ownerPage.getByLabel("Confirmer le nouveau mot de passe").fill(replacementPassword);
        await ownerPage.getByRole("button", { name: "Modifier le mot de passe" }).click();
        await expect(ownerPage, "onboarding continues automatically at first-site setup").toHaveURL(
          /\/onboarding\/first-site/,
          { timeout: 30_000 },
        );
        const gates = acceptance.harness.queryRows(`SELECT state FROM private.credential_gates WHERE organization_id = '${organizationId}'`);
        expect(gates, "the Owner has one credential gate").toHaveLength(1);
        expect(rowField(gates[0], "state"), "password change completes the credential gate").toBe("completed");
      });

      await test.step("an invalidated session offers recovery without a redirect loop", async () => {
        await verifyHotReadDenials(401, "SESSION_INVALIDATED");
        const staleContext = await browser.newContext(identityContextOptions());
        try {
          await staleContext.addCookies(temporarySessionCookies);
          const recovery = await staleContext.request.get("/onboarding/first-site", { maxRedirects: 0 });
          expect(recovery.status(), "invalidated onboarding returns a recovery page").toBe(200);
          const stalePage = await staleContext.newPage();
          await stalePage.goto("/onboarding/first-site");
          await expect(stalePage.getByRole("heading", { name: "Reconnectez-vous", exact: true })).toBeVisible();
          await expect(stalePage.getByRole("button", { name: "Créer le premier site" })).toHaveCount(0);
          for (const path of ["/dashboard?entry=login", "/start", "/admin", "/select-organization"]) {
            await stalePage.goto(path);
            await expect(stalePage).toHaveURL(/\/login\?reauth=1$/);
          }
          await expect(stalePage.getByRole("button", { name: "Se connecter", exact: true })).toBeVisible();
        } finally {
          await staleContext.close();
        }
      });

      await test.step("create the first site and open the workspace", async () => {
        await expect(
          ownerPage.getByRole("heading", { name: "Créez votre premier site" }),
        ).toBeVisible();
        await ownerPage.getByLabel("Nom du site").fill(`Atlas Casa ${Date.now()}`);
        const attemptStart = contextRequests.length;
        const completionStart = contextCompletions.length;
        await ownerPage.getByRole("button", { name: "Créer le premier site" }).click();
        await expect(ownerPage, "first site unlocks the dashboard").toHaveURL(/\/dashboard/, { timeout: 30_000 });
        await expect(
          ownerPage.locator("#dashboard-heading"),
          "the dashboard renders the provisioned organization after first-site completion",
        ).toBeVisible({ timeout: 30_000 });
        await expect(ownerPage.locator("#dashboard-heading")).toContainText(applicant.gymName);
        const attemptEnd = contextRequests.length;
        const completionEnd = contextCompletions.length;
        const transitionAttempts = contextRequests.slice(attemptStart, attemptEnd);
        const transitionCompletions = contextCompletions.slice(completionStart, completionEnd);
        const successfulCompletions = transitionCompletions.filter((entry) => entry.status >= 200 && entry.status < 300).length;
        await testInfo.attach("first-site completion upstream /v1/me/context count", {
          body: JSON.stringify({ attempts: transitionAttempts.length, completions: transitionCompletions.length, successful: successfulCompletions }),
          contentType: "application/json",
        });
        console.log(`first-site completion upstream /v1/me/context: attempts=${transitionAttempts.length} completions=${transitionCompletions.length} successful=${successfulCompletions}`);
        const organizations = acceptance.harness.queryRows(
          `SELECT status FROM app.organizations WHERE id = '${organizationId}'`,
        );
        expect(asString(rowField(organizations[0], "status"), "status"), "expected first-site setup to activate the organization").toBe("active");
        expect(await siteCountFor(acceptance, organizationId), "first-site setup creates exactly one site").toBe(1);
      });

      await test.step("reload without recreating the organization or site", async () => {
        const receipts = acceptance.harness.queryRows(
          `SELECT count(*) AS "count" FROM private.owner_first_sites WHERE organization_id = '${organizationId}'`,
        );
        expect(asInt(rowField(receipts[0], "count"), "count"), "expected exactly one first-site receipt").toBe(1);
        await ownerPage.reload();
        await expect(ownerPage, "the workspace survives a reload").toHaveURL(/\/dashboard/, { timeout: 30_000 });
        await ownerPage.goto("/onboarding/first-site");
        await expect(ownerPage, "completed setup leaves first-site").toHaveURL(/\/dashboard/, { timeout: 30_000 });
        expect(await siteCountFor(acceptance, organizationId), "reload creates no additional site").toBe(1);
      });
    } finally {
      await ownerContext.close();
    }
  });

  test("a confirmed rejection persists and removes both decision controls", async ({
    acceptance,
    page,
  }) => {
    const applicant = uniqueApplicant("reject");

    await test.step("submit and open the pending application", async () => {
      await submitDemoRequest(page, applicant, acceptance);
      await signInAsPlatformAdmin(page);
      await openApplication(page, applicant.email);
    });

    await test.step("confirm the rejection", async () => {
      await page.getByRole("button", { name: "Reject application" }).click();
      await expect(page.getByRole("group", { name: "Confirm rejection" })).toBeVisible();
      await page.getByRole("button", { name: "Confirm rejection" }).click();
      await expect(
        detailsSection(page).getByText("Rejected", { exact: true }),
        "the stored decision is rejected",
      ).toBeVisible({ timeout: 30_000 });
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
      expect(asString(rowField(rows[0], "status"), "status"), "expected the demo request to stay rejected").toBe("rejected");
    });
  });

  test("a stale rejection decision conflicts and recovers to the stored rejection", async ({
    acceptance,
    browser,
  }) => {
    const applicant = uniqueApplicant("stale");
    const first: BrowserContext = await browser.newContext(identityContextOptions());
    const second: BrowserContext = await browser.newContext(identityContextOptions());
    const firstPage = await first.newPage();
    const secondPage = await second.newPage();
    try {
      await test.step("hold the pending decision open in the first session", async () => {
        await submitDemoRequest(firstPage, applicant, acceptance);
        await signInAsPlatformAdmin(firstPage);
        await openApplication(firstPage, applicant.email);
      });

      await test.step("decide the same application in the second session", async () => {
        await signInAsPlatformAdmin(secondPage);
        await openApplication(secondPage, applicant.email);
        await secondPage.getByRole("button", { name: "Reject application" }).click();
        await secondPage.getByRole("button", { name: "Confirm rejection" }).click();
        await expect(
          secondPage.getByRole("group", { name: "Confirm rejection" }),
          "the decided application closes its confirmation",
        ).toHaveCount(0, { timeout: 30_000 });
      });

      await test.step("confirm the stale decision and read the stored state", async () => {
        await firstPage.getByRole("button", { name: "Reject application" }).click();
        await firstPage.getByRole("button", { name: "Confirm rejection" }).click();
        await expect(
          firstPage.getByText("This application is already decided. Its decision state and audit trail are final.", { exact: true }),
          "a stale decision reports the stored decision",
        ).toBeVisible({ timeout: 30_000 });
        await expect(
          detailsSection(firstPage).getByText("Rejected", { exact: true }),
          "the stored rejection is re-read",
        ).toBeVisible();
        await expect(firstPage.getByRole("button", { name: "Reject application" })).toHaveCount(0);
        await expect(firstPage.getByRole("button", { name: "Approve application" })).toHaveCount(0);
        const rows = acceptance.harness.queryRows(`SELECT status, decision_version FROM private.demo_requests WHERE email = '${applicant.email}'`);
        expect(rows, "the stale decision leaves exactly one request").toHaveLength(1);
        expect(rowField(rows[0], "status"), "the stale submission preserves the rejection").toBe("rejected");
        expect(asInt(rowField(rows[0], "decision_version"), "decision_version"), "the stale submission does not decide twice").toBe(1);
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
    const adminContext: BrowserContext = await browser.newContext(identityContextOptions());
    const adminPage = await adminContext.newPage();
    try {
      const firstPassword = await test.step("approve the application", async () => {
        await submitDemoRequest(adminPage, applicant, acceptance);
        await signInAsPlatformAdmin(adminPage);
        await openApplication(adminPage, applicant.email);
        await adminPage.getByRole("button", { name: "Approve application" }).click();
        await adminPage.getByRole("button", { name: "Confirm approval" }).click();
        await expect(
          detailsSection(adminPage).getByText("Approved", { exact: true }),
        ).toBeVisible({ timeout: 30_000 });
        await waitForCredentialMail(acceptance, applicant.email, 1);
        return acceptance.mail.credentialFor(applicant.email);
      });

      await test.step("reissue the owner credential", async () => {
        await waitForCredentialMail(acceptance, applicant.email, 1);
        const delivery = adminPage.getByRole("region", { name: "Owner credential onboarding", exact: true });
        await adminPage.getByRole("button", { name: "Issue a new temporary credential" }).click();
        await expect(
          adminPage.getByText("A new credential attempt was recorded."),
        ).toBeVisible({ timeout: 30_000 });
        await expect(delivery.getByText("2", { exact: true })).toBeVisible();
        await waitForCredentialMail(acceptance, applicant.email, 2);
        const gates = acceptance.harness.queryRows(
          `SELECT generation, state FROM private.credential_gates WHERE auth_user_id = (SELECT auth_user_id FROM app.staff_memberships WHERE organization_id = (SELECT organization_id FROM private.provisioning_operations WHERE application_id = (SELECT id FROM private.demo_requests WHERE email = '${applicant.email}')))`,
        );
        expect(gates, "reissue preserves one credential gate").toHaveLength(1);
        expect(asInt(rowField(gates[0], "generation"), "generation"), "expected the reissue to advance the credential generation").toBe(2);
        expect(rowField(gates[0], "state"), "reissue requires another password change").toBe("change_required");
      });

      await test.step("sign in with the current credential only", async () => {
        const currentPassword = acceptance.mail.credentialFor(applicant.email);
        const ownerContext: BrowserContext = await browser.newContext(identityContextOptions());
        const ownerPage = await ownerContext.newPage();
        try {
          await ownerPage.goto("/login");
          await ownerPage.getByLabel("E-mail", { exact: true }).fill(applicant.email);
          await ownerPage.getByLabel("Mot de passe", { exact: true }).fill(firstPassword);
          await ownerPage.getByRole("button", { name: "Se connecter", exact: true }).click();
          await expect(ownerPage.getByRole("main").getByRole("alert"), "the previous credential cannot sign in").toHaveText("Échec de la connexion : Adresse e-mail ou mot de passe incorrect.");
          await expect(ownerPage, "the replaced credential leaves the caller signed out").toHaveURL(/\/login(?:\?|$)/);
          await signIn(ownerPage, applicant.email, currentPassword);
          await expect(
            ownerPage.getByRole("heading", { name: "Choisissez votre mot de passe" }),
          ).toBeVisible({ timeout: 30_000 });
        } finally {
          await ownerContext.close();
        }
      });
    } finally {
      await adminContext.close();
    }
  });

  test("a platform admin provisions the first Owner of a manually created organization", async ({ page, browser, request, acceptance }) => {
    const organizationId = randomUUID();
    const gymName = `Atlas manual ${organizationId}`;
    const applicant = uniqueApplicant("manual");
    acceptance.harness.adminSql(`
      INSERT INTO app.organizations (id, name, slug, status)
      VALUES ('${organizationId}', '${gymName}', 'manual-${organizationId}', 'provisioning')
    `);
    const path = `${LOCAL_API_URL}/admin/organizations/${organizationId}/first-owner`;
    const memberToken = acceptance.auth.tokenFor(JOURNEY_FIXTURES.owner);
    const denied = await request.post(path, {
      headers: { Authorization: `Bearer ${memberToken}` },
      data: { name: applicant.fullName, email: applicant.email },
    });
    expect(denied.status()).toBe(403);

    await signInAsPlatformAdmin(page);
    await page.goto(`/admin/organizations/${organizationId}`);
    await page.getByLabel("Name", { exact: true }).fill(applicant.fullName);
    await page.getByLabel("Email address", { exact: true }).fill(JOURNEY_FIXTURES.owner.email);
    const createOwner = page.getByRole("button", { name: "Create Owner account" });
    await createOwner.click();
    await expect(page.getByRole("alert").filter({ hasText: "This email address" })).toContainText("This email address is already in use.");
    expect(acceptance.harness.queryRows(`SELECT id FROM app.staff_memberships WHERE organization_id = '${organizationId}'`)).toEqual([]);

    await page.getByLabel("Name", { exact: true }).fill(applicant.fullName);
    await page.getByLabel("Email address", { exact: true }).fill(applicant.email);
    await createOwner.click();
    await expect(page.getByText("Owner account created. The temporary credentials were sent.")).toBeVisible();

    const adminToken = acceptance.auth.tokenFor(JOURNEY_FIXTURES.platformAdmin);
    const replay = () => request.post(path, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: { name: applicant.fullName, email: applicant.email },
    });
    const results = await Promise.all([replay(), replay()]);
    for (const response of results) expect(await response.json()).toMatchObject({ status: "finalized" });
    expect(acceptance.harness.queryRows(`
      SELECT display_name, contact_email FROM app.staff_memberships
      WHERE organization_id = '${organizationId}' AND role = 'owner' AND revoked_at IS NULL
    `)).toEqual([{ display_name: applicant.fullName, contact_email: applicant.email }]);
    expect(acceptance.mail.messages().filter(message => message.to.includes(applicant.email))).toHaveLength(1);

    const ownerContext = await browser.newContext(identityContextOptions());
    try {
      const ownerPage = await ownerContext.newPage();
      const temporary = acceptance.mail.credentialFor(applicant.email);
      const replacement = `Owner-manual-${randomUUID()}!`;
      await signIn(ownerPage, applicant.email, temporary);
      await expect(ownerPage.getByRole("heading", { name: "Choisissez votre mot de passe" })).toBeVisible();
      await ownerPage.getByLabel("Mot de passe temporaire actuel").fill(temporary);
      await ownerPage.getByLabel("Nouveau mot de passe", { exact: true }).fill(replacement);
      await ownerPage.getByLabel("Confirmer le nouveau mot de passe").fill(replacement);
      await ownerPage.getByRole("button", { name: "Modifier le mot de passe" }).click();
      await expect(ownerPage.getByRole("heading", { name: "Créez votre premier site" })).toBeVisible({ timeout: 30_000 });
      await ownerPage.getByLabel("Nom du site").fill("Atlas First Site");
      await ownerPage.getByRole("button", { name: "Créer le premier site" }).click();
      await expect(ownerPage.locator("#dashboard-heading")).toContainText(gymName);
      expect(await siteCountFor(acceptance, organizationId)).toBe(1);
    } finally {
      await ownerContext.close();
    }
  });

  test("a platform admin without membership cannot open customer data", async ({ page }) => {
    const organizationId = JOURNEY_FIXTURES.owner.organizationId;
    await test.step("deny the customer workspace", async () => {
      await signInAsPlatformAdmin(page);
      await page.goto(`/dashboard/members?organization=${organizationId}`);
      await expect(
        page.getByRole("heading", { name: "Membres indisponibles" }),
        "customer data stays closed without membership",
      ).toBeVisible();
      await expect(
        page.getByText("Vous n’avez pas accès à cette salle ou à ce site."),
      ).toBeVisible();
    });
  });

  test("a refused time zone stays on its field in every administrator form and locks no gym out", async ({ page, browser, acceptance }) => {
    const tag = randomUUID();
    const gymName = `Atlas zones ${tag}`;
    const renamed = `Atlas zones renamed ${tag}`;
    const slug = `zones-${tag}`;
    const owner = JOURNEY_FIXTURES.multiOrganization;
    const storedSites = (organizationId: string) => acceptance.harness.queryRows(
      `SELECT name, timezone FROM app.sites WHERE organization_id = '${organizationId}' ORDER BY name`,
    );
    const storedOrganization = (organizationId: string) => acceptance.harness.queryRows(
      `SELECT name, timezone FROM app.organizations WHERE id = '${organizationId}'`,
    );
    await signInAsPlatformAdmin(page);

    const organizationId = await test.step("refuse, then create the organization", async () => {
      await page.goto("/admin/organizations/new");
      const name = page.getByRole("textbox", { name: "Organization name", exact: true });
      const zone = page.getByRole("combobox", { name: "Time zone", exact: true });
      const submit = page.getByRole("button", { name: "Create organization", exact: true });
      await name.fill(gymName);
      await page.getByRole("textbox", { name: "Slug", exact: true }).fill(slug);
      await expectRefusedTimezone(page, {
        scope: page.locator("body"),
        zone,
        submit,
        kept: name,
        keptValue: gymName,
        selected: "Africa/Casablanca",
      });
      expect(acceptance.harness.queryRows(`SELECT id FROM app.organizations WHERE slug = '${slug}'`), "a refused zone creates nothing").toEqual([]);

      await chooseTimeZone(page, zone, "paris", /Europe\/Paris/);
      await submit.click();
      await expect(page).toHaveURL(/\/admin\/organizations\/[0-9a-f-]{36}$/);
      await expect(page.getByRole("heading", { level: 1, name: gymName, exact: true })).toBeVisible();
      const rows = acceptance.harness.queryRows(`SELECT id FROM app.organizations WHERE slug = '${slug}'`);
      expect(rows, "the valid submit creates one organization").toHaveLength(1);
      return asString(rowField(rows[0], "id"), "id");
    });

    acceptance.harness.adminSql(`
      UPDATE app.organizations SET status = 'active' WHERE id = '${organizationId}';
      INSERT INTO app.sites (id, organization_id, name, timezone)
        VALUES ('${randomUUID()}', '${organizationId}', 'Main site', 'Europe/Paris');
      INSERT INTO app.staff_memberships (id, organization_id, auth_user_id, role)
        VALUES ('${randomUUID()}', '${organizationId}', '${owner.userId}', 'owner');
    `);
    await page.reload();

    const details = page.getByRole("region", { name: "Organization details", exact: true });
    const sites = page.getByRole("region", { name: "Sites", exact: true });
    const siteRows = sites.getByRole("listitem");

    await test.step("refuse, then save the organization details", async () => {
      const name = details.getByRole("textbox", { name: "Organization name", exact: true });
      const zone = details.getByRole("combobox", { name: "Time zone", exact: true });
      const submit = details.getByRole("button", { name: "Save organization details", exact: true });
      await name.fill(renamed);
      await expectRefusedTimezone(page, { scope: details, zone, submit, kept: name, keptValue: renamed, selected: "Europe/Paris" });
      await page.reload();
      await expect(name).toHaveValue(gymName);
      await expect(zone).toHaveValue("Europe/Paris");
      expect(storedOrganization(organizationId)).toEqual([{ name: gymName, timezone: "Europe/Paris" }]);

      await name.fill(renamed);
      await chooseTimeZone(page, zone, "london", /Europe\/London/);
      await submit.click();
      await expect(page.getByRole("heading", { level: 1, name: renamed, exact: true })).toBeVisible();
      expect(storedOrganization(organizationId)).toEqual([{ name: renamed, timezone: "Europe/London" }]);
      await page.reload();
    });

    await test.step("refuse, then save the site", async () => {
      await expect(siteRows).toHaveCount(1);
      const name = siteRows.getByRole("textbox", { name: "Site name", exact: true });
      const zone = siteRows.getByRole("combobox", { name: "Time zone", exact: true });
      const submit = siteRows.getByRole("button", { name: "Save", exact: true });
      await name.fill("Front desk");
      await expectRefusedTimezone(page, { scope: siteRows, zone, submit, kept: name, keptValue: "Front desk", selected: "Europe/Paris" });
      await page.reload();
      await expect(name).toHaveValue("Main site");
      await expect(zone).toHaveValue("Europe/Paris");
      expect(storedSites(organizationId)).toEqual([{ name: "Main site", timezone: "Europe/Paris" }]);

      await name.fill("Front desk");
      await chooseTimeZone(page, zone, "maroc", /Africa\/Casablanca/);
      await submit.click();
      await expect.poll(() => storedSites(organizationId)).toEqual([{ name: "Front desk", timezone: "Africa/Casablanca" }]);
      await page.reload();
      await expect(name).toHaveValue("Front desk");
      await expect(zone).toHaveValue("Africa/Casablanca");
    });

    await test.step("refuse, then add exactly one site and empty the form", async () => {
      const form = sites.locator("form").filter({ has: page.getByRole("button", { name: "Add site", exact: true }) });
      const name = form.getByRole("textbox", { name: "Site name", exact: true });
      const zone = form.getByRole("combobox", { name: "Time zone", exact: true });
      const submit = form.getByRole("button", { name: "Add site", exact: true });
      await name.fill("Second site");
      await expectRefusedTimezone(page, { scope: form, zone, submit, kept: name, keptValue: "Second site", selected: "Europe/London" });
      expect(storedSites(organizationId), "a refused zone adds no site").toHaveLength(1);

      await expect(zone, "Add site starts on the organization zone").toHaveValue("Europe/London");
      await submit.click();
      await expect(siteRows).toHaveCount(2);
      await expect(name, "a successful add empties the form").toHaveValue("");
      await expect(zone, "a successful add returns to the organization zone").toHaveValue("Europe/London");
      await expect(form.getByText(TIMEZONE_ERROR, { exact: true })).toHaveCount(0);
      expect(storedSites(organizationId)).toEqual([
        { name: "Front desk", timezone: "Africa/Casablanca" },
        { name: "Second site", timezone: "Europe/London" },
      ]);
    });

    const suspensionTag = randomUUID().slice(0, 8);
    const suspensionReason = `Payment overdue ${suspensionTag}`;
    const activationNote = `Paid after review ${suspensionTag}`;
    const staff = JOURNEY_FIXTURES.manager;
    const memberId = randomUUID();
    const staffMembershipId = randomUUID();
    const staffAssignmentId = randomUUID();
    const originalName = `Read Only ${suspensionTag}`;
    const changedName = `Suspended edit ${suspensionTag}`;
    const siteRowsForStaff = acceptance.harness.queryRows(
      `SELECT id FROM app.sites WHERE organization_id = '${organizationId}' ORDER BY name LIMIT 1`,
    );
    const staffSiteId = asString(rowField(siteRowsForStaff[0], "id"), "id");
    acceptance.harness.adminSql(`
      INSERT INTO app.staff_memberships (id, organization_id, auth_user_id, role)
        VALUES ('${staffMembershipId}', '${organizationId}', '${staff.userId}', 'manager');
      INSERT INTO app.site_assignments (id, organization_id, staff_membership_id, site_id)
        VALUES ('${staffAssignmentId}', '${organizationId}', '${staffMembershipId}', '${staffSiteId}');
      INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
        VALUES ('${memberId}', '${organizationId}', '${staffSiteId}', 'Read', 'Only ${suspensionTag}', 'active');
    `);

    const staffContext = await browser.newContext(identityContextOptions());
    const ownerContext = await browser.newContext(identityContextOptions());
    try {
      await test.step("the Owner opens the workspace before suspension", async () => {
        const ownerPage = await ownerContext.newPage();
        await signIn(ownerPage, owner.email, FIXTURE_PASSWORD);
        await expect(ownerPage.getByRole("heading", { level: 1, name: "Choisissez une organisation", exact: true }), "sign-in settles on the organization chooser").toBeVisible();
        await ownerPage.goto(`/dashboard?organization=${organizationId}`);
        await expect(ownerPage.locator("#dashboard-heading")).toContainText(renamed);
      });

      await test.step("staff edits a member before the admin suspends the gym", async () => {
        const staffPage = await staffContext.newPage();
        await signIn(staffPage, staff.email, FIXTURE_PASSWORD);
        await staffPage.goto(`${LOCAL_WEB_URL}/dashboard/members/${memberId}/edit?organization=${organizationId}`);
        const fullName = staffPage.getByLabel("Nom complet", { exact: true });
        await expect(fullName).toHaveValue(originalName);
        await fullName.fill(changedName);
        await expect(fullName).toHaveValue(changedName);
      });

      await test.step("the admin suspends at 390px with the keyboard and a required reason", async () => {
        await page.setViewportSize({ width: 390, height: 844 });
        const trigger = page.getByRole("button", { name: "Suspend organization", exact: true });
        await expect(trigger).toBeVisible();
        await trigger.focus();
        await page.keyboard.press("Enter");
        const confirmation = page.getByRole("group", { name: `Suspend ${renamed}?`, exact: true });
        const reason = confirmation.getByRole("textbox", { name: "Reason (private, our team only)", exact: true });
        await expect(confirmation).toBeVisible();
        await expect(reason, "the confirmation moves keyboard focus to the reason").toBeFocused();
        await expect(confirmation.getByText("Registrations, payments, edits, imports and automatic archive stop.", { exact: true })).toBeVisible();
        await expect(confirmation.getByText("Reading, the owner's data export and subscription dates continue.", { exact: true })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(confirmation).toHaveCount(0);
        await expect(trigger).toBeFocused();

        await page.keyboard.press("Enter");
        await expect(confirmation).toBeVisible();
        await expect(reason).toBeFocused();
        await page.keyboard.type(suspensionReason);
        await expect(reason).toHaveValue(suspensionReason);
        const confirmButton = confirmation.getByRole("button", { name: "Confirm suspend", exact: true });
        await confirmButton.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("heading", { level: 1, name: renamed, exact: true })).toBeVisible();
        await expect(page.getByText(suspensionReason, { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Reactivate gym", exact: true })).toBeVisible();
        await expect(page.getByText("No reason was recorded", { exact: true })).toHaveCount(0);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
          "the suspended organization page fits a 390px phone",
        ).toBe(true);
        expect(acceptance.harness.queryRows(
          `SELECT status FROM app.organizations WHERE id = '${organizationId}'`,
        )).toEqual([{ status: "suspended" }]);
        expect(acceptance.harness.queryRows(
          `SELECT metadata->>'reason' AS reason FROM private.audit_events
           WHERE organization_id = '${organizationId}' AND event_type = 'organization.suspended'`,
        )).toEqual([{ reason: suspensionReason }]);
      });

      await test.step("the staff member's save is refused and the typed value stays", async () => {
        const staffPages = staffContext.pages();
        const staffPage = staffPages[0];
        if (!staffPage) throw new Error("Expected an open staff page");
        await staffPage.getByRole("button", { name: "Enregistrer le membre", exact: true }).click();
        await expect(
          staffPage.getByRole("main").getByRole("alert"),
          "the suspended gym refuses the save in French",
        ).toHaveText("Cette salle est en lecture seule tant qu’elle n’est pas active.", { timeout: 30_000 });
        await expect(staffPage.getByLabel("Nom complet", { exact: true })).toHaveValue(changedName);
        await expect(staffPage.getByText(suspensionReason)).toHaveCount(0);
        expect(acceptance.harness.queryRows(
          `SELECT full_name FROM app.customers WHERE id = '${memberId}'`,
        )).toEqual([{ full_name: originalName }]);
      });

      await test.step("the Owner sees the suspension panel and opens the export", async () => {
        const ownerPage = ownerContext.pages()[0];
        if (!ownerPage) throw new Error("Expected an open owner page");
        await ownerPage.setViewportSize({ width: 390, height: 844 });
        await ownerPage.goto(`${LOCAL_WEB_URL}/dashboard?organization=${organizationId}`);
        const panel = ownerPage.getByRole("region", { name: "Votre salle est suspendue", exact: true });
        await expect(panel).toBeVisible();
        await expect(panel.getByText("Les inscriptions, les paiements et les modifications sont arrêtés. Vos membres, vos paiements et votre historique restent visibles. Rien n’a été supprimé.", { exact: true })).toBeVisible();
        await expect(panel.getByRole("link", { name: "Télécharger mes données", exact: true })).toBeVisible();
        await expect(panel.getByRole("link", { name: "Voir mon abonnement", exact: true })).toBeVisible();
        await expect(
          panel.getByText("Contactez l’équipe GymTrack.", { exact: true }).or(
            panel.getByRole("button", { name: "Contacter GymTrack sur WhatsApp", exact: true }),
          ),
        ).toBeVisible();
        await expect(ownerPage.getByText(suspensionReason)).toHaveCount(0);
        expect(
          await ownerPage.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
          "the suspended Owner panel fits a 390px phone",
        ).toBe(true);
        await panel.getByRole("link", { name: "Télécharger mes données", exact: true }).click();
        await expect(ownerPage).toHaveURL((url) =>
          url.pathname === "/dashboard/gym" &&
          url.searchParams.get("organization") === organizationId &&
          url.hash === "#gym-export",
        );
        await expect(ownerPage.getByRole("region", { name: "Exporter mes données", exact: true })).toBeVisible();
      });

      await test.step("the admin reactivates the gym and access returns", async () => {
        const note = page.getByRole("textbox", { name: "Activation note (optional, private, our team only)", exact: true });
        await note.fill(activationNote);
        await expect(note).toHaveValue(activationNote);
        const reactivate = page.getByRole("button", { name: "Reactivate gym", exact: true });
        await reactivate.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("button", { name: "Suspend organization", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Reactivate gym", exact: true })).toHaveCount(0);
        expect(acceptance.harness.queryRows(
          `SELECT status FROM app.organizations WHERE id = '${organizationId}'`,
        )).toEqual([{ status: "active" }]);
        expect(acceptance.harness.queryRows(
          `SELECT metadata->>'note' AS note FROM private.audit_events
           WHERE organization_id = '${organizationId}' AND event_type = 'organization.activated'
           ORDER BY created_at DESC, id DESC LIMIT 1`,
        )).toEqual([{ note: activationNote }]);

        const ownerPage = ownerContext.pages()[0];
        if (!ownerPage) throw new Error("Expected the open owner page");
        await ownerPage.goto(`${LOCAL_WEB_URL}/dashboard?organization=${organizationId}`);
        await expect(ownerPage.getByRole("region", { name: "Votre salle est suspendue", exact: true })).toHaveCount(0);
        await expect(ownerPage.locator("#dashboard-heading")).toContainText(renamed);

        const staffPage = staffContext.pages()[0];
        if (!staffPage) throw new Error("Expected the open staff page");
        await staffPage.reload();
        const fullName = staffPage.getByLabel("Nom complet", { exact: true });
        await expect(fullName).toHaveValue(originalName);
        await fullName.fill(changedName);
        await staffPage.getByRole("button", { name: "Enregistrer le membre", exact: true }).click();
        await expect(staffPage).toHaveURL((url) => url.pathname === `/dashboard/members/${memberId}`, { timeout: 30_000 });
        expect(acceptance.harness.queryRows(
          `SELECT full_name FROM app.customers WHERE id = '${memberId}'`,
        )).toEqual([{ full_name: changedName }]);
      });
    } finally {
      await Promise.all([staffContext.close(), ownerContext.close()]);
      acceptance.harness.adminSql(`
        DELETE FROM app.customers WHERE id = '${memberId}';
        DELETE FROM app.site_assignments WHERE id = '${staffAssignmentId}';
        DELETE FROM app.staff_memberships WHERE id = '${staffMembershipId}';
      `);
    }
  });
});
