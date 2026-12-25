import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";

import { signIn } from "./browser-steps.ts";
import { expect, test } from "./journey-fixtures.ts";
import { LOCAL_ADMIN_KEY, LOCAL_AUTH_URL } from "./local-auth-server.ts";
import { LOCAL_WEB_URL, type MemberAcceptanceHarness } from "./local-harness.ts";

async function createOwner(
  acceptance: MemberAcceptanceHarness,
  request: APIRequestContext,
  password: string,
) {
  const userId = randomUUID();
  const organizationId = randomUUID();
  const email = `recovery-${userId}@example.test`;
  const organizationName = `Recovery gym ${userId.slice(0, 8)}`;
  const headers = { apikey: LOCAL_ADMIN_KEY };
  const created = await request.post(`${LOCAL_AUTH_URL}/auth/v1/admin/users`, {
    headers,
    data: { id: userId, email, email_confirm: true, app_metadata: { gymtrack_credential_generation: 1 } },
  });
  expect(created.ok(), "the local provider creates the account").toBe(true);
  const secured = await request.put(`${LOCAL_AUTH_URL}/auth/v1/admin/users/${userId}`, {
    headers,
    data: { password },
  });
  expect(secured.ok(), "the local provider stores the first password").toBe(true);
  acceptance.harness.adminSql(`
    INSERT INTO app.organizations (id, name, slug, status)
    VALUES ('${organizationId}', '${organizationName}', 'recovery-${userId}', 'active');
    INSERT INTO app.staff_memberships (organization_id, auth_user_id, role)
    VALUES ('${organizationId}', '${userId}', 'owner');
    INSERT INTO app.sites (id, organization_id, name, timezone)
    VALUES ('${randomUUID()}', '${organizationId}', 'Recovery site', 'Africa/Casablanca');
    INSERT INTO private.credential_gates
      (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, completed_at)
    SELECT '${userId}', 1, 'completed', '${organizationId}', issued, issued + interval '72 hours', issued, issued
    FROM (SELECT now() - interval '5 minutes' AS issued) gate;
  `);
  return { userId, email, organizationName };
}

function recoveryLink(acceptance: MemberAcceptanceHarness, email: string): string {
  const message = acceptance.mail.messages().find((entry) => entry.to.includes(email));
  return /Choose a new password: (\S+)/.exec(message?.text ?? "")?.[1] ?? "";
}

for (const width of [1280, 412]) {
  test(`a forgotten password is replaced from the emailed link and other sessions end at ${width} px`, async ({
    acceptance,
    browser,
    page,
    request,
  }) => {
    const initial = `Initial-${randomUUID()}`;
    const replacement = `Replaced-${randomUUID()}`;
    const account = await createOwner(acceptance, request, initial);
    const otherDevice = await browser.newContext();
    try {
      const otherPage = await otherDevice.newPage();
      await signIn(otherPage, account, initial);
      await page.setViewportSize({ width, height: 900 });

      await test.step("ask for a link from the sign-in screen", async () => {
        await page.goto(`${LOCAL_WEB_URL}/login`);
        await page.getByLabel("E-mail", { exact: true }).fill(account.email);
        await page.getByRole("link", { name: "Mot de passe oublié ?" }).click();
        await expect(page.getByRole("heading", { name: "Mot de passe oublié ?", exact: true })).toBeVisible();
        await expect(page.getByLabel("E-mail", { exact: true }), "the typed address is kept").toHaveValue(account.email);
        await page.getByRole("button", { name: "Envoyer le lien", exact: true }).click();
        await expect(
          page.getByText("Si un compte existe pour cette adresse, nous avons envoyé un lien pour choisir un nouveau mot de passe. Vérifiez aussi vos courriers indésirables."),
        ).toBeVisible();
      });

      await test.step("choose a new password from the emailed link", async () => {
        await expect
          .poll(() => recoveryLink(acceptance, account.email), { message: "the reset mail reaches the sink" })
          .toContain(`${LOCAL_WEB_URL}/reset-password#`);
        await page.goto(recoveryLink(acceptance, account.email));
        await expect(page.getByRole("heading", { name: "Choisissez un nouveau mot de passe", exact: true })).toBeVisible();
        await page.getByLabel("Nouveau mot de passe", { exact: true }).fill(replacement);
        await expect(page, "the secret leaves the address bar").toHaveURL(`${LOCAL_WEB_URL}/reset-password`);
        await page.getByLabel("Confirmer le nouveau mot de passe", { exact: true }).fill(replacement);
        await page.getByRole("button", { name: "Modifier le mot de passe", exact: true }).click();
        await expect(page.getByText("Mot de passe modifié. Connectez-vous avec votre nouveau mot de passe.")).toBeVisible({
          timeout: 30_000,
        });
        expect(
          (await page.context().cookies()).filter((cookie) => cookie.name.startsWith("sb-")),
          "no session reaches the browser",
        ).toEqual([]);
      });

      await test.step("the other session is refused on its next request", async () => {
        await otherPage.goto(`${LOCAL_WEB_URL}/dashboard`);
        await expect(otherPage).toHaveURL(`${LOCAL_WEB_URL}/login?reauth=1`);
        await expect(otherPage.getByRole("heading", { name: "Se connecter", exact: true })).toBeVisible();
      });

      await test.step("only the new password signs in", async () => {
        await page.getByRole("link", { name: "Aller à la connexion" }).click();
        await page.getByLabel("E-mail", { exact: true }).fill(account.email);
        await page.getByLabel("Mot de passe", { exact: true }).fill(initial);
        await page.getByRole("button", { name: "Se connecter", exact: true }).click();
        await expect(page.getByRole("alert").filter({ hasText: "Échec de la connexion" })).toHaveText(
          "Échec de la connexion : Adresse e-mail ou mot de passe incorrect.",
        );
        const [gate] = acceptance.harness.queryRows(
          `SELECT floor(extract(epoch FROM invalid_before)) AS cutoff FROM private.credential_gates WHERE auth_user_id = '${account.userId}'`,
        );
        await expect
          .poll(() => Math.floor(Date.now() / 1000), {
            message: "the new session is issued after the cut-off second",
          })
          .toBeGreaterThan(Number(gate?.cutoff));
        await signIn(page, account, replacement);
        await expect(page.getByRole("heading", { level: 1, name: account.organizationName })).toBeVisible();
      });
    } finally {
      await otherDevice.close();
    }
  });
}
