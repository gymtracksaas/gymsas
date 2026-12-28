import test, { after } from "node:test";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { closeSharedBrowser, mountComponent } from "./component-browser.mjs";

after(async () => {
  await closeSharedBrowser();
});

const FIXTURE = "test-support/messages-editor.fixture.tsx";

test("a detail goes to the cursor, the preview follows and the saved text is announced", async () => {
  await using screen = await mountComponent(FIXTURE);
  const { page } = screen;
  const text = page.getByLabel("Texte du message", { exact: true });
  await text.fill("Bonjour !");
  await text.evaluate((field) => field.setSelectionRange(8, 8));
  await page.getByRole("button", { name: "Prénom", exact: true }).press("Enter");
  await expect(text).toHaveValue("Bonjour {prenom}!");
  await expect(text).toBeFocused();
  await expect(page.getByRole("region", { name: "Aperçu" })).toContainText("Bonjour Fatima!");
  await expect(page.getByText("17 / 600 caractères")).toBeVisible();
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Texte enregistré.");
  await expect(page.getByText("Texte de votre salle", { exact: true })).toBeVisible();
  await expect(page.getByTestId("calls")).toHaveText("save welcome fr Bonjour {prenom}!");
  await page.getByRole("button", { name: /^Reçu/ }).click();
  await expect(page.getByRole("alertdialog"), "a saved text leaves without a question").toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Reçu", exact: true })).toBeFocused();
  assert.deepEqual(screen.pageErrors, []);
});

test("a refused or unconfirmed text stays, and leaving it asks first", async () => {
  await using screen = await mountComponent(FIXTURE);
  const { page } = screen;
  const text = page.getByLabel("Texte du message", { exact: true });
  await text.fill("Bonjour {unknown}");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("{unknown}");
  await expect(text).toBeFocused();
  await expect(text).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("calls")).toHaveText("");
  await text.fill("Perdu");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("pas pu confirmer");
  await expect(text).toHaveValue("Perdu");

  const language = page.getByLabel("Langue du message");
  await language.selectOption({ label: "Darija" });
  await page.getByRole("alertdialog").getByRole("button", { name: "Continuer la saisie" }).click();
  await expect(language).toHaveValue("fr");
  await expect(text).toHaveValue("Perdu");
  await language.selectOption({ label: "Darija" });
  await page.getByRole("alertdialog").getByRole("button", { name: "Abandonner" }).click();
  await expect(language).toHaveValue("darija");
  await expect(text).toHaveValue(/^Mer7ba bik/);
  assert.deepEqual(screen.pageErrors, []);
});

test("restoring asks first and gives the default text back", async () => {
  await using screen = await mountComponent(FIXTURE);
  const { page } = screen;
  await page.getByRole("button", { name: /^Fin d’abonnement proche/ }).click();
  const text = page.getByLabel("Texte du message", { exact: true });
  await expect(text).toHaveValue("Salut {prenom}");
  const restore = page.getByRole("button", { name: "Rétablir le texte par défaut", exact: true });
  await restore.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(restore).toBeFocused();
  await expect(page.getByTestId("calls")).toHaveText("");
  await restore.click();
  await dialog.getByRole("button", { name: "Rétablir", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(text).toHaveValue(/^Bonjour \{prenom\}/);
  await expect(text).toBeFocused();
  await expect(restore).toHaveCount(0);
  await expect(page.getByTestId("calls")).toHaveText("restore ending fr");
  assert.deepEqual(screen.pageErrors, []);
});
