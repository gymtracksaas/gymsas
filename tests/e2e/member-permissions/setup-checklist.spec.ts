import { captureProofScreenshot } from "../proof-screenshot.ts";
import { randomUUID } from "node:crypto";
import { noCustomActionsTest as test, expect } from "./journey-fixtures.ts";
import { signIn } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, LOCAL_WEB_URL } from "./local-harness.ts";

test("Owner setup checklist starts empty, follows real data, hides, reopens and offers French and Darija guides", async ({ page, acceptance }, testInfo) => {
  const owner = JOURNEY_FIXTURES.owner;
  const freshOrganizationId = randomUUID();
  const freshSiteId = randomUUID();
  const freshMembershipId = randomUUID();
  const planName = `Setup ${randomUUID()}`;
  const returningOrganizationId = randomUUID();
  const returningStaffUserId = randomUUID();
  const returningDashboardUrl = `${LOCAL_WEB_URL}/dashboard?organization=${returningOrganizationId}`;

  try {
    await test.step("a new gym shows zero completed steps and opens gym details from the first step", async () => {
      await signIn(page, owner);
      acceptance.harness.adminSql(`
        INSERT INTO app.organizations(id, name, slug, status)
          VALUES ('${freshOrganizationId}', 'Journey Setup', 'journey-setup-${freshOrganizationId}', 'active');
        INSERT INTO app.sites(id, organization_id, name)
          VALUES ('${freshSiteId}', '${freshOrganizationId}', 'Setup Site');
        INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role)
          VALUES ('${freshMembershipId}', '${freshOrganizationId}', '${owner.userId}', 'owner');
      `);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${LOCAL_WEB_URL}/dashboard?organization=${freshOrganizationId}`);
      const checklist = page.getByRole("region", { name: "Bien démarrer votre salle" });
      await expect(checklist).toBeVisible();
      await expect(checklist.getByRole("status").filter({ hasText: "0 sur 8 étapes terminées" })).toBeVisible();
      const steps = checklist.getByRole("listitem");
      await expect(steps).toHaveCount(8);
      await expect(steps.first()).toContainText("Informations de la salle");
      await expect(steps.first().getByRole("link", { name: "Ouvrir Ma salle", exact: true }))
        .toHaveAttribute("href", `/dashboard/gym?organization=${freshOrganizationId}`);
      await steps.first().getByRole("link", { name: "Ouvrir Ma salle", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Ma salle", exact: true })).toBeVisible();
      await expect(page).toHaveURL(`${LOCAL_WEB_URL}/dashboard/gym?organization=${freshOrganizationId}`);
      expect(acceptance.harness.queryRows(`SELECT hidden FROM app.organization_setup_checklists WHERE organization_id = '${freshOrganizationId}'`))
        .toEqual([]);
    });

    await test.step("the guide switches to Darija and back with the keyboard at 390px", async () => {
      await page.goto(`${LOCAL_WEB_URL}/dashboard?organization=${freshOrganizationId}`);
      const darija = page.getByRole("button", { name: "Darija", exact: true });
      await darija.focus();
      await page.keyboard.press("Enter");
      await expect(darija).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("heading", { name: "Bda mzyan m3a salle dyalek", exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Ma3loumat dyal salle", exact: true })).toBeVisible();
      const french = page.getByRole("button", { name: "Français", exact: true });
      await french.focus();
      await page.keyboard.press("Enter");
      await expect(french).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("heading", { name: "Bien démarrer votre salle", exact: true })).toBeVisible();
    });

    await test.step("reopening from gym settings restores a hidden checklist and creating a plan marks its step done", async () => {
      acceptance.harness.adminSql(`
        INSERT INTO app.organizations(id, name, slug, status)
          VALUES ('${returningOrganizationId}', 'Journey Returning', 'journey-returning-${returningOrganizationId}', 'active');
        INSERT INTO app.organization_setup_checklists(organization_id, hidden)
          VALUES ('${returningOrganizationId}', true);
        INSERT INTO app.sites(id, organization_id, name)
          VALUES ('${randomUUID()}', '${returningOrganizationId}', 'Returning Site');
        INSERT INTO auth.users(id) VALUES ('${returningStaffUserId}');
        INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role) VALUES
          ('${randomUUID()}', '${returningOrganizationId}', '${owner.userId}', 'owner'),
          ('${randomUUID()}', '${returningOrganizationId}', '${returningStaffUserId}', 'manager');
      `);
      await page.goto(`${LOCAL_WEB_URL}/dashboard/gym?organization=${returningOrganizationId}`);
      await expect(page.getByRole("heading", { name: "Configuration de la salle", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Réafficher la liste de démarrage", exact: true }).click();
      await expect(page.getByRole("link", { name: "Ouvrir le tableau de bord", exact: true })).toBeVisible();
      expect(acceptance.harness.queryRows(`SELECT hidden, skipped_staff FROM app.organization_setup_checklists WHERE organization_id = '${returningOrganizationId}'`))
        .toEqual([{ hidden: false, skipped_staff: false }]);
      await page.getByRole("link", { name: "Ouvrir le tableau de bord", exact: true }).click();
      await expect(page).toHaveURL(returningDashboardUrl);
      const checklist = page.getByRole("region", { name: "Bien démarrer votre salle" });
      const planItem = checklist.getByRole("listitem").filter({ hasText: "Première formule" });
      await expect(planItem).toBeVisible();
      await expect(planItem.getByText("À faire", { exact: true })).toBeVisible();
      await planItem.getByRole("link", { name: "Ouvrir les formules", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Formules", exact: true })).toBeVisible();
      await page.getByRole("link", { name: "Ajouter une formule", exact: true }).click();
      await page.getByLabel("Nom de la formule", { exact: true }).fill(planName);
      await page.getByLabel("Durée (mois)", { exact: true }).fill("1");
      await page.getByLabel("Prix", { exact: true }).fill("250");
      await page.getByRole("button", { name: "Ajouter la formule", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Formule ajoutée", exact: true })).toBeVisible();
      expect(acceptance.harness.queryRows(`SELECT name FROM app.membership_plans WHERE organization_id = '${returningOrganizationId}'`))
        .toEqual([{ name: planName }]);
      await page.goto(returningDashboardUrl);
      const completedPlanItem = page.getByRole("region", { name: "Bien démarrer votre salle" })
        .getByRole("listitem").filter({ hasText: "Première formule" });
      await expect(completedPlanItem.getByText("Terminé", { exact: true })).toBeVisible();
      await expect(completedPlanItem.getByRole("link", { name: "Ouvrir les formules", exact: true })).toHaveCount(0);
      const staffedItem = page.getByRole("region", { name: "Bien démarrer votre salle" })
        .getByRole("listitem").filter({ hasText: "Équipe et rôles" });
      await expect(staffedItem.getByText("Terminé", { exact: true })).toBeVisible();
      await expect(staffedItem.getByRole("button", { name: "Ignorer cette étape", exact: true })).toHaveCount(0);
    });

    await test.step("the owner chooses an insurance type, rejects zero and verifies saved terms at 390px", async () => {
      await page.goto(`${LOCAL_WEB_URL}/dashboard/gym?organization=${returningOrganizationId}`);
      const insurance = page.getByRole("region", { name: "Assurance" });
      await insurance.getByRole("checkbox", { name: "Activer l’assurance" }).check();
      await insurance.getByLabel("Type d’assurance").selectOption("yearly");
      await expect(insurance.getByText("Début le 15 mars 2027 : valable jusqu’au 14 mars 2028 inclus.")).toBeVisible();
      await insurance.getByLabel("Prix (MAD)").fill("0");
      await insurance.getByRole("button", { name: "Confirmer les réglages" }).click();
      await expect(insurance.getByRole("alert")).toContainText("strictement supérieur");
      await insurance.getByLabel("Prix (MAD)").fill("100");
      await insurance.getByLabel("Conditions").selectOption("required");
      await insurance.getByRole("button", { name: "Confirmer les réglages" }).click();
      await expect(insurance.getByRole("status")).toContainText("enregistrés");
      await page.reload();
      await expect(insurance.getByLabel("Type d’assurance")).toHaveValue("yearly");
      await expect(insurance.getByLabel("Prix (MAD)")).toHaveValue("100.00");
      await insurance.getByLabel("Type d’assurance").selectOption("calendar");
      await expect(insurance.getByText("Payée le 15 mars 2027 : valable jusqu’au 31 décembre 2027 inclus.")).toBeVisible();
      await insurance.getByLabel("Type d’assurance").selectOption("once");
      await expect(insurance.getByText("Payée le 15 mars 2027 : valable à vie.")).toBeVisible();
      await insurance.getByRole("checkbox", { name: "Activer l’assurance" }).uncheck();
      await insurance.getByRole("button", { name: "Confirmer les réglages" }).click();
      await expect(insurance.getByRole("status")).toContainText("enregistrés");
    });

    await test.step("the owner creates, edits and stops a fee with a keyboard and phone layout", async () => {
      await page.goto(`${LOCAL_WEB_URL}/dashboard/gym?organization=${returningOrganizationId}`);
      await page.getByRole("link", { name: "Gérer les frais" }).click();
      await expect(page.getByRole("heading", { name: "Frais", exact: true })).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "Aucun frais enregistré" })).toBeVisible();
      const create = page.getByRole("form", { name: "Créer un frais" });
      await create.getByRole("button", { name: "Carte", exact: true }).click();
      await create.getByLabel("Prix (MAD)").fill("0");
      await create.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await expect(create.getByRole("alert")).toContainText("strictement supérieur");
      await create.getByLabel("Prix (MAD)").fill("20");
      await create.getByLabel("Fréquence").selectOption("true");
      const save = create.getByRole("button", { name: "Enregistrer", exact: true });
      await save.focus();
      await page.keyboard.press("Enter");
      const edit = page.getByRole("form", { name: "Modifier Carte" });
      await expect(edit.getByLabel("Prix (MAD)")).toHaveValue("20.00");
      await edit.getByLabel("Prix (MAD)").fill("25");
      await edit.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await expect.poll(() => acceptance.harness.queryRows(`SELECT price_minor::text AS price FROM app.organization_fees WHERE organization_id='${returningOrganizationId}'`))
        .toEqual([{ price: "2500" }]);
      await expect(edit.getByRole("status")).toContainText("Frais enregistré");
      await edit.getByLabel("Statut").selectOption("false");
      await edit.getByRole("button", { name: "Arrêter le frais" }).click();
      await expect.poll(() => acceptance.harness.queryRows(`SELECT active FROM app.organization_fees WHERE organization_id='${returningOrganizationId}'`)).toEqual([{ active: false }]);
      await page.reload();
      await expect(edit.getByLabel("Prix (MAD)")).toHaveValue("25.00");
      await expect(edit.getByLabel("Statut")).toHaveValue("false");
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      await captureProofScreenshot(page, testInfo, "fee-settings-phone");
    });

    await test.step("the profile shows a paid lifetime insurance and its payment at 390px", async () => {
      const insured = randomUUID();
      const payment = randomUUID();
      acceptance.harness.adminSql(`
        BEGIN;
        INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name)
          SELECT '${insured}', organization_id, id, 'Assurance', 'Test' FROM app.sites WHERE organization_id = '${returningOrganizationId}' LIMIT 1;
        INSERT INTO app.payments(id, organization_id, customer_id, line_count, amount_minor, received_at, recorded_by_auth_user_id, collected_site_id)
          SELECT '${payment}', organization_id, id, 1, 10000, now(), '${owner.userId}', site_id FROM app.customers WHERE id = '${insured}';
        INSERT INTO app.payment_lines(organization_id, payment_id, position, kind, label, amount_minor)
          VALUES ('${returningOrganizationId}', '${payment}', 1, 'insurance', 'Assurance', 10000);
        INSERT INTO app.member_insurance_periods(organization_id, customer_id, payment_id, payment_position, kind, price_minor, starts_on)
          VALUES ('${returningOrganizationId}', '${insured}', '${payment}', 1, 'once', 10000, CURRENT_DATE - 1);
        COMMIT;
      `);
      await page.goto(`${LOCAL_WEB_URL}/dashboard/members/${insured}?organization=${returningOrganizationId}`);
      const section = page.getByRole("region", { name: "Assurance", exact: true });
      await expect(section).toBeVisible();
      await expect(section.getByText("Assurée à vie", { exact: true })).toBeVisible();
      await expect(section.getByText("Une seule fois", { exact: true })).toBeVisible();
      const [receipt] = acceptance.harness.queryRows(`SELECT receipt_number::text AS number FROM app.payment_receipts WHERE payment_id='${payment}' AND organization_id='${returningOrganizationId}'`);
      await expect(section).toContainText(`100,00 MAD · Reçu ${receipt!.number}`);
      await expect(section).not.toContainText(payment);
    });

    await test.step("skipping the optional staff step survives reload and hiding the list keeps it hidden", async () => {
      await page.goto(`${LOCAL_WEB_URL}/dashboard?organization=${freshOrganizationId}`);
      const checklist = page.getByRole("region", { name: "Bien démarrer votre salle" });
      const staffItem = checklist.getByRole("listitem").filter({ hasText: "Équipe et rôles" });
      const skip = staffItem.getByRole("button", { name: "Ignorer cette étape", exact: true });
      await skip.focus();
      await page.keyboard.press("Enter");
      await expect(staffItem.getByText("Étape facultative ignorée.", { exact: true })).toBeVisible();
      await expect(staffItem.getByRole("button", { name: "Réafficher l’étape", exact: true })).toBeVisible();
      await page.reload();
      const reloadedStaff = page.getByRole("region", { name: "Bien démarrer votre salle" })
        .getByRole("listitem").filter({ hasText: "Équipe et rôles" });
      await expect(reloadedStaff.getByRole("button", { name: "Réafficher l’étape", exact: true })).toBeVisible();
      expect(acceptance.harness.queryRows(`SELECT hidden, skipped_staff FROM app.organization_setup_checklists WHERE organization_id = '${freshOrganizationId}'`))
        .toEqual([{ hidden: false, skipped_staff: true }]);
      const hide = page.getByRole("button", { name: "Masquer la liste", exact: true });
      await page.setViewportSize({ width: 360, height: 800 });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const french = checklist.getByRole("button", { name: "Français", exact: true });
      await expect(french).toBeVisible();
      await expect(hide).toBeVisible();
      const center = (element: Element) => {
        const box = element.getBoundingClientRect();
        return box.top + box.height / 2;
      };
      expect(Math.abs(await french.evaluate(center) - await hide.evaluate(center))).toBeLessThan(2);
      await hide.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("region", { name: "Bien démarrer votre salle" })).toHaveCount(0);
      await page.reload();
      await expect(page.getByRole("region", { name: "Bien démarrer votre salle" })).toHaveCount(0);
      expect(acceptance.harness.queryRows(`SELECT hidden, skipped_staff FROM app.organization_setup_checklists WHERE organization_id = '${freshOrganizationId}'`))
        .toEqual([{ hidden: true, skipped_staff: true }]);
    });
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.organization_setup_checklists WHERE organization_id = '${freshOrganizationId}';
      DELETE FROM app.sites WHERE organization_id = '${freshOrganizationId}';
      DELETE FROM app.staff_memberships WHERE organization_id = '${freshOrganizationId}';
      DELETE FROM app.organizations WHERE id = '${freshOrganizationId}';
      UPDATE app.staff_memberships SET revoked_at = now() WHERE organization_id = '${returningOrganizationId}' AND revoked_at IS NULL;
    `);
  }
});
