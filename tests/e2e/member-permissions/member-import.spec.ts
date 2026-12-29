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
