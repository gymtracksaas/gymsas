import { readFile } from "node:fs/promises";

import { noCustomActionsTest as test, expect } from "./journey-fixtures.ts";
import { signIn } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, LOCAL_WEB_URL } from "./local-harness.ts";

test("the owner opens a list, returns to the same month and downloads both files with the keyboard on a phone", async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const month = new Date().toISOString().slice(0, 7);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto(`${LOCAL_WEB_URL}/dashboard/report?organization=${owner.organizationId}&month=${month}`);
  await expect(page.getByText("Mois en cours", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByRole("link", { name: /^Inscriptions : / }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Inscriptions" })).toBeVisible();
  await page.getByRole("link", { name: "Rapport mensuel", exact: true }).last().click();
  await expect(page.getByRole("combobox", { name: "Mois", exact: true })).toHaveValue(month);

  for (const [format, start] of [["PDF", "%PDF-"], ["CSV", "\uFEFF\"Mois\";"]] as const) {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: `Télécharger en ${format}`, exact: true }).press("Enter");
    const file = await download;
    expect(file.suggestedFilename()).toBe(`gymtrack-rapport-${month}.${format.toLowerCase()}`);
    expect((await readFile(await file.path())).toString("utf8").startsWith(start)).toBe(true);
    await expect(page.getByText(`Fichier ${format} téléchargé.`, { exact: true })).toBeVisible();
  }
  expect(acceptance.harness.queryRows(`SELECT count(*)::int AS lines FROM private.audit_events
    WHERE organization_id = '${owner.organizationId}' AND event_type = 'settings.report_downloaded'`)).toEqual([{ lines: 2 }]);
});
