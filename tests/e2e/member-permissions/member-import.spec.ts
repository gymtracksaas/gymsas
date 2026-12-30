import { randomInt, randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";

import { ownerFunctionalTest as test, expect } from "./journey-fixtures.ts";
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from "./local-harness.ts";

const owner = JOURNEY_FIXTURES.owner;
const site = JOURNEY_SITES.primary;

function phone(): string {
  return `+2127${String(randomInt(0, 100_000_000)).padStart(8, "0")}`;
}

function csv(rows: string[][]): Buffer {
  const header = ["Nom complet", "Téléphone", "Email", "Formule", "Date de fin"];
  const lines = [header, ...rows].map((row) =>
    row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(";"));
  return Buffer.from(lines.join("\r\n"), "utf8");
}

function scoped(path: string): string {
  return `${LOCAL_WEB_URL}${path}${path.includes("?") ? "&" : "?"}organization=${encodeURIComponent(owner.organizationId)}`;
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
}

test("owner uploads, corrects, skips, compares, reopens and cancels an import draft", async ({ page, acceptance }, testInfo) => {
  if (testInfo.project.name.includes("mobile")) {
    await page.setViewportSize({ width: 390, height: 844 });
  }
  const stamp = randomUUID().replaceAll("-", "").slice(0, 8);
  const existingPhone = phone();
  const phoneA = phone();
  const phoneB = phone();
  const phoneC = phone();
  const existingLast = `Doublon${stamp}`;
  const existingName = `Hind ${existingLast}`;
  acceptance.harness.adminSql(`
    INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, phone, status)
    VALUES ('${randomUUID()}', '${owner.organizationId}', '${site.id}', 'Hind', '${existingLast}', '${existingPhone}', 'active');
  `);

  await page.goto(scoped("/dashboard/members/import"));
  await expect(page.getByRole("heading", { level: 1, name: "Importer des membres" })).toBeVisible();
  await expect(page.getByText("Ce que donne chaque ligne :", { exact: true })).toBeVisible();
  await expect(page.getByText("Avec une formule active et une date de fin : membre couvert jusqu’à cette date, indiqué « Repris de votre ancien fichier », sans paiement ni montant à encaisser.", { exact: true })).toBeVisible();
  await page.getByLabel("Site de destination", { exact: true }).selectOption(site.id);
  await page.locator('input[type="file"]').setInputFiles({
    name: "membres.csv",
    mimeType: "text/csv",
    buffer: csv([
      ["Amina Prête", phoneA, `amina.${stamp}@example.test`, "", ""],
      ["Bilal Erreur", "pas-un-numero", "", "", ""],
      ["Salma Ignorer", phoneC, "", "", ""],
      [existingName, existingPhone, "", "", ""],
    ]),
  });
  await expect(page.getByRole("heading", { level: 2, name: /Associer les colonnes/ })).toBeVisible();
  const verify = page.getByRole("button", { name: "Vérifier les lignes", exact: true });
  await expect(verify).toBeEnabled();
  const draftResponse = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/dashboard/members/import/drafts");
  await verify.click();
  const draftCreated = await draftResponse;
  expect(await draftCreated.json()).toMatchObject({ status: "draft", totalRows: 4 });
  expect(draftCreated.status()).toBe(201);

  await expect(page.getByRole("heading", { level: 2, name: "Vérifier et corriger les lignes", exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  const row = (rowNumber: number) => page.locator("li").filter({
    has: page.getByText(`Ligne ${rowNumber}`, { exact: true }),
  });

  const errorRow = row(3);
  await expect(errorRow.getByText("À corriger", { exact: true })).toBeVisible();
  await expect(errorRow.getByText("Téléphone invalide", { exact: false })).toBeVisible();
  await errorRow.getByRole("button", { name: "Corriger", exact: true }).click();
  const form = errorRow.locator("form");
  const phoneInput = form.getByLabel("Téléphone", { exact: true });
  await phoneInput.focus();
  await page.keyboard.press("Control+A");
  await page.keyboard.type(phoneB);
  await expect(phoneInput).toHaveValue(phoneB);
  await form.getByRole("button", { name: "Enregistrer et vérifier", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Ligne 3 corrigée et vérifiée." })).toBeVisible();
  await expect(errorRow.getByText("Prête", { exact: true })).toBeVisible();
  await expect(errorRow.getByText("Corrigée", { exact: true })).toBeVisible();
  await expect(errorRow.getByRole("checkbox", { name: "Sélectionner la ligne 3 pour l’import" })).toBeChecked();

  const skipRow = row(4);
  await skipRow.getByRole("button", { name: "Ignorer", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Ligne 4 ignorée pour l’import." })).toBeVisible();
  await expect(skipRow.getByText("Ignorée", { exact: true })).toBeVisible();
  await expect(skipRow.getByRole("button", { name: "Rétablir", exact: true })).toBeVisible();

  const duplicateRow = row(5);
  await expect(duplicateRow.getByText("Doublon possible", { exact: true })).toBeVisible();
  await expect(duplicateRow.getByText("Membre existant", { exact: true })).toBeVisible();
  await expect(duplicateRow.locator("p").filter({ hasText: existingName })).toBeVisible();
  await expect(duplicateRow.getByText("Même téléphone", { exact: true })).toBeVisible();
  await expect(duplicateRow.getByText("Nom très proche", { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.getByRole("button", { name: "Retour aux brouillons", exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Brouillons en cours" })).toBeVisible();
  const draftCard = page.locator("li").filter({
    has: page.getByRole("button", { name: "Reprendre", exact: true }),
  });
  await expect(draftCard).toHaveCount(1);
  await expect(draftCard).toContainText("4 lignes");
  await expect(draftCard).toContainText("2 prêtes");
  await expect(draftCard).toContainText("1 doublon");
  await expect(draftCard).toContainText("1 ignorée");
  await draftCard.getByRole("button", { name: "Reprendre", exact: true }).click();

  await expect(page.getByRole("heading", { level: 2, name: "Vérifier et corriger les lignes", exact: true })).toBeVisible();
  await expect(row(3).getByText("Corrigée", { exact: true })).toBeVisible();
  await expect(row(3).getByRole("checkbox", { name: "Sélectionner la ligne 3 pour l’import" })).toBeChecked();
  await expect(row(4).getByText("Ignorée", { exact: true })).toBeVisible();
  await expect(row(5).getByText("Doublon possible", { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.getByRole("button", { name: "Annuler l’import", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Annuler cet import ?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Confirmer l’annulation", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Importer des membres" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Import annulé." })).toBeVisible();
  await expect(page.getByText("Aucun brouillon en cours.", { exact: false })).toBeVisible();
  await expect(acceptance.harness.queryRows(`
    SELECT id FROM app.customers
    WHERE organization_id = '${owner.organizationId}'
      AND phone IN ('${phoneA}', '${phoneB}', '${phoneC}', '${existingPhone}')
      AND id <> (SELECT id FROM app.customers
        WHERE organization_id = '${owner.organizationId}' AND phone = '${existingPhone}' AND last_name = '${existingLast}')
  `)).toHaveLength(0);
  acceptance.harness.adminSql(`
    DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND last_name = '${existingLast}';
  `);
});

test("owner imports a dated row as previous-file coverage and corrects its date", async ({ page, acceptance }, testInfo) => {
  if (testInfo.project.name.includes("mobile")) {
    await page.setViewportSize({ width: 390, height: 844 });
  }
  const stamp = randomUUID().replaceAll("-", "").slice(0, 8);
  const planId = randomUUID();
  const planName = `Reprise ${stamp}`;
  const memberName = `Nora Reprise${stamp}`;
  const memberPhone = phone();
  let draftId = "";
  const [dates] = acceptance.harness.queryRows(`SELECT
    ((now() AT TIME ZONE 'Africa/Casablanca')::date + 10)::text AS end_date,
    ((now() AT TIME ZONE 'Africa/Casablanca')::date + 20)::text AS corrected_end_date,
    ((now() AT TIME ZONE 'Africa/Casablanca')::date + 30)::text AS third_end_date`);
  const endDate = String(dates?.end_date);
  const correctedDate = String(dates?.corrected_end_date);
  const thirdDate = String(dates?.third_end_date);
  const shownDate = (date: string) => date.split("-").reverse().join("/");
  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
    VALUES ('${planId}', '${owner.organizationId}', '${planName}', 1, 200);
  `);
  try {
    await page.goto(scoped("/dashboard/members/import"));
    await expect(page.getByRole("heading", { level: 1, name: "Importer des membres" })).toBeVisible();
    await page.getByLabel("Site de destination", { exact: true }).selectOption(site.id);
    await page.locator('input[type="file"]').setInputFiles({
      name: "membres.csv",
      mimeType: "text/csv",
      buffer: csv([[memberName, memberPhone, "", planName, endDate]]),
    });
    await expect(page.getByRole("heading", { level: 2, name: /Associer les colonnes/ })).toBeVisible();
    const draftResponse = page.waitForResponse((response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/dashboard/members/import/drafts");
    await page.getByRole("button", { name: "Vérifier les lignes", exact: true }).click();
    const draftCreated = await draftResponse;
    expect(draftCreated.status()).toBe(201);
    const draft = await draftCreated.json();
    expect(draft).toMatchObject({ status: "draft", totalRows: 1 });
    draftId = draft.id as string;
    await expect(page.getByRole("heading", { level: 2, name: "Vérifier et corriger les lignes", exact: true })).toBeVisible();
    await expect(page.getByText("Repris de votre ancien fichier · 0 MAD à encaisser", { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.getByRole("button", { name: "Importer les membres", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Importer les membres ?" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("1 ligne sélectionnée sera enregistrée comme membre. Une formule et une date de fin donnent un abonnement repris de votre ancien fichier, sans paiement ; les autres lignes restent sans abonnement.");
    const confirmResponse = page.waitForResponse((response) =>
      response.request().method() === "POST"
      && new URL(response.url()).pathname === `/dashboard/members/import/drafts/${draftId}/import`);
    await dialog.getByRole("button", { name: "Confirmer l’import", exact: true }).click();
    const response = await confirmResponse;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      draftId,
      status: "imported",
      counts: { imported: 1, refused: 0, skipped: 0, waiting: 0 },
    });
    await expect(page.getByRole("heading", { name: "Résultat de l’import", exact: true })).toBeVisible();
    await expect(page.getByText("Les membres avec une formule et une date de fin sont couverts jusqu’à cette date et apparaissent « Repris de votre ancien fichier ». Les autres apparaissent « Sans abonnement ». Aucun paiement ni montant impayé n’est créé.", { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const [imported] = acceptance.harness.queryRows(`
      SELECT c.id::text AS member_id, m.id::text AS membership_id, m.end_date::text AS end_date,
        m.imported_from_file AS imported,
        (SELECT count(*)::int FROM app.membership_periods p WHERE p.membership_id = m.id) AS periods
      FROM app.customers c JOIN app.memberships m ON m.customer_id = c.id
      WHERE c.organization_id = '${owner.organizationId}' AND c.phone = '${memberPhone}'
    `);
    expect(imported).toMatchObject({ end_date: endDate, imported: true, periods: 0 });
    const memberId = String(imported?.member_id);
    const membershipId = String(imported?.membership_id);

    await page.goto(`${LOCAL_WEB_URL}/dashboard/members/${memberId}?organization=${owner.organizationId}`);
    const summary = page.getByRole("region", { name: "Abonnement et paiement", exact: true });
    await expect(summary.getByText("Repris de votre ancien fichier", { exact: true })).toBeVisible();
    await expect(summary.getByText(`Valable jusqu’au ${shownDate(endDate)}`, { exact: true })).toBeVisible();
    await expect(summary.getByRole("button", { name: "Renouveler", exact: true })).toBeVisible();
    await expect(summary.getByRole("button", { name: "Encaisser ou Non payé", exact: true })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    await summary.getByRole("button", { name: "Corriger la date reprise", exact: true }).click();
    const correction = page.getByRole("dialog", { name: "Corriger la date reprise", exact: true });
    await expect(correction).toBeVisible();
    await correction.getByLabel("Nouvelle date de fin", { exact: true }).fill(correctedDate);
    await correction.getByLabel("Motif de la correction", { exact: true }).fill("Date du papier");
    await expectNoHorizontalOverflow(page);
    await correction.getByRole("button", { name: "Confirmer la correction", exact: true }).click();
    await expect(correction.getByRole("status").filter({ hasText: "Date reprise corrigée." })).toBeVisible();
    await expect.poll(() => acceptance.harness.queryRows(`
      SELECT end_date::text AS end_date, imported_from_file AS imported
      FROM app.memberships WHERE id = '${membershipId}'
    `)).toEqual([{ end_date: correctedDate, imported: true }]);
    await correction.getByRole("button", { name: "Fermer", exact: true }).click();
    await expect(summary.getByText(`Valable jusqu’au ${shownDate(correctedDate)}`, { exact: true })).toBeVisible();

    await summary.getByRole("button", { name: "Corriger la date reprise", exact: true }).click();
    await expect(correction).toBeVisible();
    await correction.getByLabel("Nouvelle date de fin", { exact: true }).fill(thirdDate);
    await correction.getByLabel("Motif de la correction", { exact: true }).fill("Autre papier");
    await correction.getByRole("button", { name: "Confirmer la correction", exact: true }).click();
    await expect(correction.getByRole("status").filter({ hasText: "Date reprise corrigée." })).toBeVisible();
    await expect.poll(() => acceptance.harness.queryRows(`
      SELECT end_date::text AS end_date, imported_from_file AS imported
      FROM app.memberships WHERE id = '${membershipId}'
    `)).toEqual([{ end_date: thirdDate, imported: true }]);
    await correction.getByRole("button", { name: "Fermer", exact: true }).click();
    await expect(summary.getByText(`Valable jusqu’au ${shownDate(thirdDate)}`, { exact: true })).toBeVisible();

    await page.goto(scoped("/dashboard/history"));
    const historyFirstRow = page.getByRole("row", { name: /a corrigé la date reprise de l’abonnement/ })
      .filter({ hasText: "Motif : Date du papier" });
    await expect(historyFirstRow).toBeVisible();
    await expect(historyFirstRow).toContainText(`du ${shownDate(endDate)} au ${shownDate(correctedDate)}`);
    const historySecondRow = page.getByRole("row", { name: /a corrigé la date reprise de l’abonnement/ })
      .filter({ hasText: "Motif : Autre papier" });
    await expect(historySecondRow).toBeVisible();
    await expect(historySecondRow).toContainText(`du ${shownDate(correctedDate)} au ${shownDate(thirdDate)}`);
    await expectNoHorizontalOverflow(page);
  } finally {
    const cleanupDraft = draftId ? `
      DELETE FROM app.staff_notifications WHERE organization_id = '${owner.organizationId}' AND event_key = 'member_import.completed:${draftId}';
      DELETE FROM app.member_import_drafts WHERE organization_id = '${owner.organizationId}' AND id = '${draftId}';
    ` : "";
    acceptance.harness.adminSql(`
      ${cleanupDraft}
      DELETE FROM app.memberships WHERE organization_id = '${owner.organizationId}'
        AND customer_id IN (SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND phone = '${memberPhone}');
      DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND phone = '${memberPhone}';
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

test("Importer opens the full import page and Back returns to a clean members list", async ({ page }) => {
  await page.goto(scoped("/dashboard/members"));
  await page.getByRole("link", { name: "Importer", exact: true }).click();
  await test.step("the full import page replaces the members list", async () => {
    await expect(page.getByRole("heading", { level: 1, name: "Importer des membres" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
  await expect(page).toHaveURL(scoped("/dashboard/members/import"));

  await page.goBack();
  await expect(page).toHaveURL(scoped("/dashboard/members"));
  await expect(page.getByRole("heading", { level: 1, name: "Membres", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
