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

test("the owner of a suspended gym can still export", async ({ page }) => {
  const { card, password } = await openExport(page, JOURNEY_FIXTURES.suspendedOwner);
  await expect(page.getByText("Cette salle est en lecture seule.", { exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await password.fill(FIXTURE_PASSWORD);
  await card.getByRole("button", { name: "Télécharger mes données", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("gymtrack-donnees.zip");
});
