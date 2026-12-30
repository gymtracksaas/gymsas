import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";

import { noCustomActionsTest as test, expect } from "./journey-fixtures.ts";
import { signIn } from "./browser-steps.ts";
import { FIXTURE_PASSWORD } from "./local-auth-server.ts";
import { JOURNEY_FIXTURES, LOCAL_WEB_URL, type MemberFixture } from "./local-harness.ts";

async function openExport(page: Page, owner: Pick<MemberFixture, "email" | "organizationId">) {
  await signIn(page, owner);
  await page.goto(`${LOCAL_WEB_URL}/dashboard/gym?organization=${owner.organizationId}`);
  const card = page.getByRole("region", { name: "Exporter mes données", exact: true });
  await expect(card).toContainText("Les photos ne sont pas incluses.");
  return { card, password: card.getByLabel("Votre mot de passe GymTrack", { exact: true }) };
}

test("the owner confirms the password with the keyboard on a phone and gets the ZIP", async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  await page.setViewportSize({ width: 390, height: 844 });
  const { card, password } = await openExport(page, owner);

  await password.fill("mauvais-mot-de-passe");
  await password.press("Enter");
  await expect(card.getByRole("alert")).toHaveText("Mot de passe incorrect. Réessayez.");
  await expect(password).toHaveValue("");
  await expect(password).toBeFocused();

  const download = page.waitForEvent("download");
  await password.fill(FIXTURE_PASSWORD);
  await password.press("Enter");
  const file = await download;
  expect(file.suggestedFilename()).toBe("gymtrack-donnees.zip");
  const bytes = await readFile(await file.path());
  expect(bytes.subarray(0, 2).toString()).toBe("PK");
  for (const name of ["LISEZ-MOI.txt", "membres.csv", "paiements.csv", "historique.csv"]) expect(bytes.includes(name)).toBe(true);
  await expect(card.getByRole("status")).toContainText("Fichier téléchargé.");
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(password).toHaveValue("");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(acceptance.harness.queryRows(`SELECT count(*)::int AS lines FROM private.audit_events
    WHERE organization_id = '${owner.organizationId}' AND event_type = 'settings.data_exported'`)).toEqual([{ lines: 1 }]);
});

test("the owner of a suspended gym sees the panel and can still export", async ({ page }) => {
  const owner = JOURNEY_FIXTURES.suspendedOwner;
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto(`${LOCAL_WEB_URL}/dashboard?organization=${owner.organizationId}`);
  const panel = page.getByRole("region", { name: "Votre salle est suspendue", exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Les inscriptions, les paiements et les modifications sont arrêtés. Vos membres, vos paiements et votre historique restent visibles. Rien n’a été supprimé.", { exact: true })).toBeVisible();
  await expect(panel.getByRole("link", { name: "Voir mon abonnement", exact: true })).toBeVisible();
  await expect(
    panel.getByText("Contactez l’équipe GymTrack.", { exact: true }).or(
      panel.getByRole("button", { name: "Contacter GymTrack sur WhatsApp", exact: true }),
    ),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);

  await panel.getByRole("link", { name: "Télécharger mes données", exact: true }).click();
  await expect(page).toHaveURL((url) =>
    url.pathname === "/dashboard/gym" &&
    url.searchParams.get("organization") === owner.organizationId &&
    url.hash === "#gym-export",
  );
  const card = page.getByRole("region", { name: "Exporter mes données", exact: true });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Les photos ne sont pas incluses.");
  const password = card.getByLabel("Votre mot de passe GymTrack", { exact: true });
  const download = page.waitForEvent("download");
  await password.fill(FIXTURE_PASSWORD);
  await card.getByRole("button", { name: "Télécharger mes données", exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("gymtrack-donnees.zip");
  const bytes = await readFile(await file.path());
  for (const name of ["LISEZ-MOI.txt", "membres.csv", "annonces.csv", "historique.csv"]) expect(bytes.includes(name)).toBe(true);
  await expect(card.getByRole("status")).toContainText("Fichier téléchargé.");
});
