import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

const webRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const repoRoot = resolve(webRoot, "../..");
const require = createRequire(import.meta.url);
const vitestRequire = createRequire(require.resolve(resolve(repoRoot, "apps/api/node_modules/vitest")));

let browserPromise;
let bundlePromise;

async function bundle() {
  if (!bundlePromise) {
    bundlePromise = (async () => {
      const { rolldown } = await import(pathToFileURL(vitestRequire.resolve("rolldown")).href);
      const stubs = resolve(webRoot, "test-support/staff-feedback-stubs");
      const stubServerModules = {
        name: "staff-feedback-stubs",
        resolveId(source) {
          if (source.endsWith("/staff/actions") || source === "../actions") return resolve(stubs, "actions.ts");
          if (source.endsWith("staff/role-options") || source === "../role-options") return resolve(stubs, "role-options.ts");
          return null;
        },
      };
      const built = await rolldown({
        input: resolve(webRoot, "test-support/staff-feedback.fixture.tsx"),
        cwd: webRoot,
        platform: "browser",
        plugins: [stubServerModules],
        resolve: { alias: { "@": resolve(webRoot, "src"), "next/link": resolve(webRoot, "test-support/app-link-stub.tsx") }, conditionNames: ["browser", "import", "default"] },
        transform: { define: { "process.env.NODE_ENV": '"test"' } },
        onwarn() {},
      });
      try {
        const { output } = await built.generate({ format: "esm" });
        return new Map(output.filter((chunk) => chunk.type === "chunk").map((chunk) => [`/${chunk.fileName}`, chunk.code]));
      } finally {
        await built.close();
      }
    })();
  }
  return bundlePromise;
}

async function mount(query, viewport = { width: 1280, height: 800 }, colorScheme = "light") {
  const chunks = await bundle();
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const chunk = chunks.get(path);
    if (chunk) {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      res.end(chunk);
      return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><html class="${colorScheme === "dark" ? "dark" : ""}"><head><meta charset="utf-8" /></head><body><div id="root"></div><script type="module" src="/staff-feedback.fixture.js"></script></body></html>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  browserPromise ??= chromium.launch({ headless: true });
  const browser = await browserPromise;
  const context = await browser.newContext({ viewport, colorScheme });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/${query}`);
  await page.waitForFunction(() => Boolean(document.getElementById("root")?.childElementCount));
  return {
    page,
    errors,
    calls: () => page.evaluate(() => window.staffCalls),
    async close() {
      await context.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

after(async () => {
  if (browserPromise) await (await browserPromise).close();
});

async function openCreation(page) {
  await page.getByRole("button", { name: "Ajouter une personne", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Ajouter une personne", exact: true });
  await expect(form).toBeVisible();
  await expect(page.getByLabel("Nom", { exact: true })).toBeFocused();
  return form;
}

async function fillCreation(page) {
  await openCreation(page);
  await page.getByLabel("Nom", { exact: true }).fill("Sara Demo");
  await page.getByLabel("E-mail", { exact: true }).fill("sara.demo@example.test");
  await page.getByLabel("Rôle personnalisé").selectOption("00000000-0000-4000-8000-000000000202");
  await page.getByRole("checkbox", { name: "North site", exact: true }).check();
}

test("confirmed creation opens a success popup with the person, role, sites and next step, then returns to Ajouter une personne", async () => {
  const screen = await mount("?view=create");
  const { page } = screen;
  await fillCreation(page);
  await page.getByRole("button", { name: "Créer le compte" }).click();
  const dialog = page.getByRole("dialog", { name: "Compte créé" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Sara Demo");
  await expect(dialog).toContainText("sara.demo@example.test");
  await expect(dialog).toContainText("Reception");
  await expect(dialog).toContainText("North site");
  await expect(dialog).toContainText("Cette personne doit se connecter avec le mot de passe temporaire et le changer dans les 72 heures.");
  await expect(dialog).not.toContainText(/mot de passe\s*:/i);
  assert.notEqual(await page.evaluate(() => document.activeElement === document.body), true, "focus moves into the popup");
  await expect(page.getByLabel("Nom", { exact: true }), "the form dialog closed").toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ajouter une personne", exact: true })).toBeFocused();
  await openCreation(page);
  await expect(page.getByLabel("Nom", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("E-mail", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Rôle personnalisé")).toHaveValue("");
  await expect(page.getByRole("checkbox", { name: "North site", exact: true })).not.toBeChecked();
  assert.deepEqual(await screen.calls(), ["POST /staff"]);
  assert.deepEqual(screen.errors, []);
  await screen.close();
});

test("refused and uncertain creations show no popup and keep the entry", async () => {
  for (const mode of ["refused", "uncertain"]) {
    const screen = await mount(`?view=create&mode=${mode}`);
    const { page } = screen;
    await fillCreation(page);
    await page.getByRole("button", { name: "Créer le compte" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Compte créé" })).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Ajouter une personne", exact: true })).toBeVisible();
    await expect(page.getByLabel("Nom", { exact: true })).toHaveValue("Sara Demo");
    await expect(page.getByLabel("E-mail", { exact: true })).toHaveValue("sara.demo@example.test");
    await expect(page.getByLabel("Rôle personnalisé")).toHaveValue("00000000-0000-4000-8000-000000000202");
    await expect(page.getByRole("checkbox", { name: "North site", exact: true })).toBeChecked();
    const result = page.getByRole("alert");
    await expect(result, mode + ": focus moves to the result instead of body").toBeFocused();
    assert.notEqual(await page.evaluate(() => document.activeElement === document.body), true, mode + ": focus is not left on body");

    await page.getByLabel("Nom", { exact: true }).click();
    await page.getByRole("button", { name: mode === "uncertain" ? "Vérifier et réessayer sans doublon" : "Créer le compte" }).click();
    await expect(page.getByRole("button", { name: mode === "uncertain" ? "Vérifier et réessayer sans doublon" : "Créer le compte" })).toBeEnabled();
    await expect(result, mode + ": focus moves to the result again after a second refusal").toBeFocused();
    assert.notEqual(await page.evaluate(() => document.activeElement === document.body), true, mode + ": focus is not left on body after a second refusal");
    assert.deepEqual(await screen.calls(), ["POST /staff", "POST /staff"]);
    await screen.close();
  }
});

test("a refused field keeps every value and takes the focus", async () => {
  const screen = await mount("?view=create&mode=field");
  const { page } = screen;
  await fillCreation(page);
  await page.getByRole("button", { name: "Créer le compte" }).click();
  const email = page.getByLabel("E-mail", { exact: true });
  await expect(page.getByRole("alert")).toContainText("Saisissez une adresse e-mail complète");
  await expect(email).toBeFocused();
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAccessibleDescription(/Saisissez une adresse e-mail complète/);
  await expect(page.getByLabel("Nom", { exact: true })).toHaveValue("Sara Demo");
  await expect(email).toHaveValue("sara.demo@example.test");
  await expect(page.getByLabel("Rôle personnalisé")).toHaveValue("00000000-0000-4000-8000-000000000202");
  await expect(page.getByRole("checkbox", { name: "North site", exact: true })).toBeChecked();
  await screen.close();
});

test("a lost connection offers a safe retry with the same key, and the next person gets a new one", async () => {
  const screen = await mount("?view=create&mode=lost");
  const { page } = screen;
  await fillCreation(page);
  await page.getByRole("button", { name: "Créer le compte" }).click();
  await expect(page.getByRole("alert")).toContainText("Le résultat est inconnu.");
  await expect(page.getByLabel("E-mail", { exact: true })).toHaveValue("sara.demo@example.test");
  await page.getByRole("button", { name: "Vérifier et réessayer sans doublon" }).click();
  const created = page.getByRole("dialog", { name: "Compte créé" });
  await expect(created).toBeVisible();
  await created.getByRole("button", { name: "Fermer", exact: true }).click();
  await fillCreation(page);
  await page.getByRole("button", { name: "Créer le compte" }).click();
  await expect(created).toBeVisible();
  const [first, retry, next, ...rest] = await page.evaluate(() => window.staffKeys);
  assert.deepEqual(rest, []);
  assert.match(first, /^[0-9a-f-]{36}$/);
  assert.equal(retry, first);
  assert.notEqual(next, first);
  assert.deepEqual(screen.errors, []);
  await screen.close();
});

test("double click creates one account", async () => {
  const screen = await mount("?view=create&mode=slow");
  const { page } = screen;
  await fillCreation(page);
  const button = page.getByRole("button", { name: "Créer le compte" });
  await button.dblclick();
  await expect(page.getByRole("button", { name: "Fermer la fenêtre" }), "the dialog stays until the result is known").toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Ajouter une personne", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Compte créé" })).toBeVisible();
  assert.deepEqual(await screen.calls(), ["POST /staff"]);
  await screen.close();
});

async function openReview(page, { role = "00000000-0000-4000-8000-000000000202", north = false, south = true } = {}) {
  await page.getByLabel("Nouveau rôle personnalisé").selectOption(role);
  const northBox = page.getByRole("checkbox", { name: "North site", exact: true });
  if ((await northBox.isChecked()) !== north) await northBox.setChecked(north);
  await page.getByRole("checkbox", { name: "South site", exact: true }).setChecked(south);
  await page.getByRole("button", { name: "Voir la modification exacte" }).click();
}

test("review dialog shows readable changes, lost access first, and confirming shows success", async () => {
  const screen = await mount("?view=assign");
  const { page } = screen;
  await openReview(page, { north: false, south: true });
  const dialog = page.getByRole("dialog", { name: "Modifier l’accès de Sara Demo ?" });
  await expect(dialog).toBeVisible();
  const text = await dialog.innerText();
  assert.match(text, /Caissier[\s\S]*Reception/);
  assert.match(text, /Sites retirés\s*North site/);
  assert.match(text, /Sites ajoutés\s*South site/);
  assert.ok(text.indexOf("Ne pourra plus") < text.indexOf("Pourra maintenant"), "lost access is listed before gained access");
  assert.match(text, /Collect cash payments/);
  assert.match(text, /Edit members/);
  assert.doesNotMatch(text, /payments\.collect|members\.create|members\.update|00000000|2026-12-23/);
  await expect(dialog.getByText("Sara Demo ne verra aucun site tant que vous n’en attribuez pas.")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("Nouveau rôle personnalisé")).toHaveValue("00000000-0000-4000-8000-000000000202");
  await expect(page.getByRole("checkbox", { name: "South site", exact: true })).toBeChecked();
  await expect(page.getByRole("button", { name: "Voir la modification exacte" })).toBeFocused();

  await page.getByRole("button", { name: "Voir la modification exacte" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Confirmer la modification" }).click();
  const applied = page.getByRole("dialog", { name: "Accès mis à jour" });
  await expect(applied).toBeVisible();
  await applied.getByRole("button", { name: "Fermer", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Accès mis à jour" })).toBeVisible();
  assert.deepEqual(await screen.calls(), [
    "POST /staff/{id}/assignment-edits",
    "POST /staff/{id}/assignment-edits",
    "POST /staff/{id}/assignment-edits/confirm",
  ]);
  assert.deepEqual(screen.errors, []);
  await screen.close();
});

test("removing the last site warns, and an unchanged selection cannot be confirmed", async () => {
  const screen = await mount("?view=assign");
  const { page } = screen;
  await openReview(page, { role: "00000000-0000-4000-8000-000000000201", north: false, south: false });
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Sara Demo ne verra aucun site tant que vous n’en attribuez pas.")).toBeVisible();
  await dialog.getByRole("button", { name: "Annuler", exact: true }).click();
  await openReview(page, { role: "00000000-0000-4000-8000-000000000201", north: true, south: false });
  await expect(dialog.getByText("Rien à modifier.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Confirmer la modification" })).toHaveCount(0);
  await screen.close();
});

test("a refused preview moves focus to the page error instead of body", async () => {
  const screen = await mount("?view=assign&mode=preview-refused");
  const { page } = screen;
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, "nothing is focused on first render");
  await openReview(page);
  const error = page.getByRole("alert");
  await expect(error).toContainText("temporairement indisponible");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(error, "focus moves to the refused preview error instead of body").toBeFocused();
  assert.notEqual(await page.evaluate(() => document.activeElement === document.body), true, "focus is not left on body");
  assert.deepEqual(screen.errors, []);
  await screen.close();
});

test("conflict asks for a new review and an unknown result blocks confirmation, neither looks like success", async () => {
  const conflict = await mount("?view=assign&mode=conflict");
  await openReview(conflict.page);
  await conflict.page.getByRole("dialog").getByRole("button", { name: "Confirmer la modification" }).click();
  await expect(conflict.page.getByRole("dialog")).toHaveCount(0);
  const conflictAlert = conflict.page.getByRole("alert");
  await expect(conflictAlert).toContainText("Vérifiez de nouveau la modification avec les valeurs actuelles");
  await expect(conflict.page.getByText("Accès mis à jour")).toHaveCount(0);
  await conflict.close();

  const unknown = await mount("?view=assign&mode=unknown");
  await openReview(unknown.page);
  await unknown.page.getByRole("dialog").getByRole("button", { name: "Confirmer la modification" }).click();
  await expect(unknown.page.getByRole("dialog").getByRole("alert")).toContainText("Rechargez la fiche de cette personne");
  await expect(unknown.page.getByRole("dialog").getByRole("button", { name: "Confirmer la modification" })).toHaveCount(0);
  await unknown.page.keyboard.press("Escape");
  await expect(unknown.page.getByRole("button", { name: "Voir la modification exacte" })).toBeDisabled();
  await unknown.close();
});

test("leaving the person asks only about unsaved role and site changes", async () => {
  const screen = await mount("?view=assign");
  const { page } = screen;
  const back = page.getByRole("link", { name: "Retour à l’équipe" });
  const role = page.getByLabel("Nouveau rôle personnalisé");
  const south = page.getByRole("checkbox", { name: "South site", exact: true });
  const question = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" });
  const pushed = async () => (await screen.calls()).filter((call) => call.startsWith("push ")).length;

  await back.click();
  assert.equal(await pushed(), 1, "an unchanged form leaves at once");

  for (const [change, restore] of [
    [() => role.selectOption("00000000-0000-4000-8000-000000000202"), () => role.selectOption("00000000-0000-4000-8000-000000000201")],
    [() => south.check(), () => south.uncheck()],
  ]) {
    const before = await pushed();
    await change();
    await back.click();
    await expect(question).toBeVisible();
    await question.getByRole("button", { name: "Continuer la saisie" }).click();
    await expect(question).toHaveCount(0);
    assert.equal(await pushed(), before);
    await restore();
    await back.click();
    await expect(question).toHaveCount(0);
    assert.equal(await pushed(), before + 1, "restored values leave at once");
  }

  await openReview(page);
  await page.getByRole("dialog").getByRole("button", { name: "Confirmer la modification" }).click();
  await page.getByRole("dialog", { name: "Accès mis à jour" }).getByRole("button", { name: "Fermer", exact: true }).click();
  const saved = await pushed();
  await back.click();
  await expect(question).toHaveCount(0);
  assert.equal(await pushed(), saved + 1, "saved values leave at once");

  await role.selectOption("00000000-0000-4000-8000-000000000201");
  await back.click();
  await question.getByRole("button", { name: "Abandonner" }).click();
  assert.equal(await pushed(), saved + 2);
  assert.deepEqual(screen.errors, []);
  await screen.close();
});

test("deactivation keeps its confirmation and styles its result", async () => {
  const screen = await mount("?view=deactivate");
  const { page } = screen;
  await page.getByRole("button", { name: "Désactiver cette personne" }).click();
  await expect(page.getByRole("alert")).toContainText("Cette personne perdra immédiatement l’accès à cette salle.");
  await page.getByRole("button", { name: "Confirmer la désactivation" }).click();
  const deactivatedResult = page.getByRole("status").filter({ hasText: "Accès désactivé" });
  await expect(page.getByText("This person is deactivated.")).toBeVisible();
  await expect(deactivatedResult, "the success result stays visible after the page shows the deactivated view").toBeVisible();
  await expect(page.getByRole("button", { name: "Désactiver cette personne" })).toHaveCount(0);
  await expect(deactivatedResult, "focus moves to the deactivation result instead of body").toBeFocused();
  await screen.close();

  const refused = await mount("?view=deactivate&mode=refused");
  await refused.page.getByRole("button", { name: "Désactiver cette personne" }).click();
  await refused.page.getByRole("button", { name: "Confirmer la désactivation" }).click();
  await expect(refused.page.getByRole("alert").filter({ hasText: "temporairement indisponible" })).toBeVisible();
  await refused.close();
});

test("a created account is not unsaved, and closing the dialog asks only about typed values", async () => {
  const screen = await mount("?view=create");
  const { page } = screen;
  await fillCreation(page);
  await page.getByRole("button", { name: "Créer le compte" }).click();
  const createdDialog = page.getByRole("dialog", { name: "Compte créé" });
  await expect(createdDialog).toBeVisible();
  await createdDialog.getByRole("button", { name: "Créer un autre compte" }).click();
  await expect(createdDialog).toHaveCount(0);
  const form = page.getByRole("dialog", { name: "Ajouter une personne", exact: true });
  const name = page.getByLabel("Nom", { exact: true });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("");

  const addStaff = page.getByRole("button", { name: "Ajouter une personne", exact: true });
  const discardDialog = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" });
  for (const leave of [
    () => page.getByRole("button", { name: "Annuler", exact: true }).click(),
    () => page.getByRole("button", { name: "Fermer la fenêtre" }).click(),
    () => page.keyboard.press("Escape"),
  ]) {
    await leave();
    await expect(discardDialog).toHaveCount(0);
    await expect(form).toHaveCount(0);
    await expect(addStaff).toBeFocused();

    await openCreation(page);
    await name.fill("Second Draft");
    await leave();
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole("button", { name: "Continuer la saisie" }).click();
    await expect(discardDialog).toHaveCount(0);
    await expect(name).toHaveValue("Second Draft");
    await expect(name).toBeFocused();

    await leave();
    await discardDialog.getByRole("button", { name: "Abandonner" }).click();
    await expect(form).toHaveCount(0);
    await expect(addStaff).toBeFocused();
    await openCreation(page);
    await expect(name).toHaveValue("");
  }
  assert.deepEqual(screen.errors, []);
  await screen.close();
});
