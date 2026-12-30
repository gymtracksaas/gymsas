import { randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Page, TestInfo } from "@playwright/test";

import { test as journeyTest, expect } from "./journey-fixtures.ts";
import { signIn } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from "./local-harness.ts";
import { RequestRecorder } from "./request-budget.ts";

type Completion = { method: string; path: string; status: number };
type ApiSink = { recorder?: RequestRecorder };

const test = journeyTest.extend<{}, { completions: Completion[]; apiSink: ApiSink }>({
  completions: [[], { scope: "worker" }],
  apiSink: [{}, { scope: "worker" }],
  webApiResponseStatus: [async ({ apiSink }, use) => {
    await use(async ({ method, path }) => {
      apiSink.recorder?.apiStarted({ method, path });
      return undefined;
    });
  }, { scope: "worker" }],
  webApiResponseCompletion: [async ({ completions, apiSink }, use) => {
    await use((completion) => {
      completions.push(completion);
      apiSink.recorder?.apiFinished(completion);
    });
  }, { scope: "worker" }],
  webApiRequestAborted: [async ({ apiSink }, use) => {
    await use((request) => {
      apiSink.recorder?.apiAborted(request);
    });
  }, { scope: "worker" }],
});

const owner = JOURNEY_FIXTURES.owner;
const site = JOURNEY_SITES.primary;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function normalizationPhone(): string {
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

function label(completion: Completion): string {
  return `${completion.method} ${completion.path.split("?", 1)[0]!.replace(UUID, ":id").replace(/\/rows\/\d+$/, "/rows/:rowNumber")}`;
}

async function settled(completions: Completion[]): Promise<void> {
  let previous = -1;
  await expect.poll(() => {
    const stable = previous === completions.length;
    previous = completions.length;
    return stable;
  }, { intervals: [400], timeout: 30_000 }).toBe(true);
}

async function record(completions: Completion[], run: () => Promise<void>): Promise<Completion[]> {
  await settled(completions);
  const start = completions.length;
  await run();
  await settled(completions);
  return completions.slice(start);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(1);
}

test("member import screens and actions stay inside their request budget", async ({ page, acceptance, completions, apiSink }, testInfo: TestInfo) => {
  const stamp = randomUUID().replaceAll("-", "").slice(0, 8);
  const existingPhone = normalizationPhone();
  const existingLast = `Budget${stamp}`;
  acceptance.harness.adminSql(`
    INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, phone, status)
    VALUES ('${randomUUID()}', '${owner.organizationId}', '${site.id}', 'Hind', '${existingLast}', '${existingPhone}', 'active');
  `);
  await signIn(page, owner);

  const recorder = new RequestRecorder();
  apiSink.recorder = recorder;
  const stop = recorder.observe(page, acceptance.auth);
  const measurements: Array<{ action: string; calls: string[]; contextCalls: number; failed: number }> = [];
  const measure = async (action: string, run: () => Promise<void>) => {
    const calls = await record(completions, run);
    const labels = calls.map(label).sort();
    const entry = {
      action,
      calls: labels,
      contextCalls: labels.filter((call) => call.includes("/v1/me/context")).length,
      failed: calls.filter(({ status }) => status >= 400).length,
    };
    measurements.push(entry);
    return entry;
  };
  try {
    const initial = await measure("open import screen", async () => {
      const response = await page.goto(scoped("/dashboard/members/import"));
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole("heading", { level: 1, name: "Importer des membres" })).toBeVisible();
      await expect(page.getByText("Aucun brouillon en cours.", { exact: false })).toBeVisible();
    });
    expect(initial.calls.filter((call) => call === "GET /member-imports/drafts")).toHaveLength(1);
    expect(initial.failed).toBe(0);

    await page.getByLabel("Site de destination", { exact: true }).selectOption(site.id);
    const inspect = await measure("upload and inspect", async () => {
      await page.locator('input[type="file"]').setInputFiles({
        name: "membres.csv",
        mimeType: "text/csv",
        buffer: csv([
          ["Amina Prête", normalizationPhone(), `amina.${stamp}@example.test`, "", ""],
          ["Bilal Erreur", "pas-un-numero", "", "", ""],
          ["Salma Ignorer", normalizationPhone(), "", "", ""],
          [`Hind ${existingLast}`, existingPhone, "", "", ""],
        ]),
      });
      await expect(page.getByRole("heading", { level: 2, name: /Associer les colonnes/ })).toBeVisible();
    });
    expect(inspect.calls).toEqual(["POST /member-imports/inspect"]);

    const created = await measure("create draft", async () => {
      const draftResponse = page.waitForResponse((response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === "/dashboard/members/import/drafts");
      await page.getByRole("button", { name: "Vérifier les lignes", exact: true }).click();
      const draftCreated = await draftResponse;
      expect(await draftCreated.json()).toMatchObject({ status: "draft", totalRows: 4 });
      expect(draftCreated.status()).toBe(201);
      await expect(page.getByRole("heading", { level: 2, name: "Vérifier et corriger les lignes", exact: true })).toBeVisible();
      await expect(page.getByText("Ligne 5", { exact: true })).toBeVisible();
    });
    expect(created.calls.filter((call) => call === "POST /member-imports/drafts")).toHaveLength(1);
    expect(created.calls.filter((call) => call === "GET /member-imports/drafts/:id")).toHaveLength(1);
    expect(created.calls.every((call) => call === "POST /member-imports/drafts" || call === "GET /member-imports/drafts/:id")).toBe(true);
    expect(created.contextCalls).toBe(0);

    const row3 = page.locator("li").filter({ has: page.getByText("Ligne 3", { exact: true }) });
    await row3.getByRole("button", { name: "Corriger", exact: true }).click();
    const form = row3.locator("form");
    await form.getByLabel("Téléphone", { exact: true }).fill(normalizationPhone());
    const corrected = await measure("correct row", async () => {
      await form.getByRole("button", { name: "Enregistrer et vérifier", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "Ligne 3 corrigée et vérifiée." })).toBeVisible();
    });
    expect(corrected.calls).toEqual(["PATCH /member-imports/drafts/:id/rows/:rowNumber"]);
    expect(corrected.contextCalls).toBe(0);

    const row4 = page.locator("li").filter({ has: page.getByText("Ligne 4", { exact: true }) });
    const skipped = await measure("skip row", async () => {
      await row4.getByRole("button", { name: "Ignorer", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "Ligne 4 ignorée pour l’import." })).toBeVisible();
    });
    expect(skipped.calls).toEqual(["PATCH /member-imports/drafts/:id/rows/:rowNumber"]);

    const saved = await measure("save draft", async () => {
      await page.getByRole("button", { name: "Enregistrer le brouillon", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "Brouillon enregistré." })).toBeVisible();
    });
    expect(saved.calls).toEqual(["POST /member-imports/drafts/:id/save"]);

    const closed = await measure("close draft", async () => {
      await page.getByRole("button", { name: "Retour aux brouillons", exact: true }).click();
      await expect(page.getByRole("heading", { level: 2, name: "Brouillons en cours" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Reprendre", exact: true })).toBeVisible();
    });
    expect(closed.calls).toEqual(["GET /member-imports/drafts"]);

    const reopened = await measure("reopen draft", async () => {
      await page.getByRole("button", { name: "Reprendre", exact: true }).click();
      await expect(page.getByRole("heading", { level: 2, name: "Vérifier et corriger les lignes", exact: true })).toBeVisible();
      await expect(page.getByText("Corrigée", { exact: true })).toBeVisible();
    });
    expect(reopened.calls).toEqual(["GET /member-imports/drafts/:id"]);

    const cancelled = await measure("cancel draft", async () => {
      await page.getByRole("button", { name: "Annuler l’import", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Annuler cet import ?" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Confirmer l’annulation", exact: true }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Importer des membres" })).toBeVisible();
      await expect(page.getByText("Aucun brouillon en cours.", { exact: false })).toBeVisible();
    });
    expect(cancelled.calls.filter((call) => call === "POST /member-imports/drafts/:id/cancel")).toHaveLength(1);
    expect(cancelled.calls.filter((call) => call === "GET /member-imports/drafts")).toHaveLength(1);
    expect(cancelled.calls).toHaveLength(2);

    const idleMark = recorder.mark();
    await recorder.settle();
    expect(recorder.requests(idleMark), "the import workspace makes no idle requests").toEqual([]);
    await testInfo.attach("member-import-request-budget.json", {
      body: JSON.stringify({ project: testInfo.project.name, measurements }, null, 2),
      contentType: "application/json",
    });
    expect(measurements.every((entry) => entry.failed === 0)).toBe(true);
  } finally {
    stop();
    apiSink.recorder = undefined;
    acceptance.harness.adminSql(`
      DELETE FROM app.member_import_drafts WHERE organization_id = '${owner.organizationId}' AND created_by_auth_user_id = '${owner.userId}';
      DELETE FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id IN (SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND last_name = '${existingLast}');
      DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND last_name = '${existingLast}';
    `);
  }
});

test("member import confirmation pauses on the member limit, resumes manually and notifies the owner", async ({ page, acceptance, completions, apiSink }, testInfo: TestInfo) => {
  if (testInfo.project.name.includes("mobile")) {
    await page.setViewportSize({ width: 390, height: 844 });
  }
  const stamp = randomUUID().replaceAll("-", "").slice(0, 8);
  const [duplicatePhone, importedPhone, waitingPhone] = [normalizationPhone(), normalizationPhone(), normalizationPhone()];
  const duplicateName = `Bilal Refus${stamp}`;
  const importedName = `Amina Prête${stamp}`;
  const waitingName = `Salma Attente${stamp}`;
  const subscriptionId = randomUUID();
  const colleagueId = randomUUID();
  let draftId: string | null = null;
  const startedAt = String(acceptance.harness.queryRows("SELECT now()::text AS at")[0]?.at);
  const activeCount = Number(acceptance.harness.queryRows(
    `SELECT count(*)::int AS count FROM app.customers WHERE organization_id = '${owner.organizationId}' AND archived_at IS NULL`,
  )[0]?.count);
  await signIn(page, owner);
  const recorder = new RequestRecorder();
  apiSink.recorder = recorder;
  const stop = recorder.observe(page, acceptance.auth);
  const measurements: Array<{ action: string; calls: string[]; contextCalls: number; failed: number }> = [];
  const measure = async (action: string, run: () => Promise<void>) => {
    const calls = await record(completions, run);
    const labels = calls.map(label).sort();
    const entry = {
      action,
      calls: labels,
      contextCalls: labels.filter((call) => call.includes("/v1/me/context")).length,
      failed: calls.filter(({ status }) => status >= 400).length,
    };
    measurements.push(entry);
    return entry;
  };
  try {
    const initial = await measure("open import screen", async () => {
      const response = await page.goto(scoped("/dashboard/members/import"));
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole("heading", { level: 1, name: "Importer des membres" })).toBeVisible();
    });
    expect(initial.calls.filter((call) => call === "GET /member-imports/drafts")).toHaveLength(1);

    await page.getByLabel("Site de destination", { exact: true }).selectOption(site.id);
    const inspect = await measure("upload and inspect", async () => {
      await page.locator('input[type="file"]').setInputFiles({
        name: "membres.csv",
        mimeType: "text/csv",
        buffer: csv([
          [duplicateName, duplicatePhone, `doublon.${stamp}@example.test`, "", ""],
          [importedName, importedPhone, `amina.${stamp}@example.test`, "", ""],
          [waitingName, waitingPhone, "", "", ""],
        ]),
      });
      await expect(page.getByRole("heading", { level: 2, name: /Associer les colonnes/ })).toBeVisible();
    });
    expect(inspect.calls).toEqual(["POST /member-imports/inspect"]);

    const created = await measure("create draft", async () => {
      const draftResponse = page.waitForResponse((response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === "/dashboard/members/import/drafts");
      await page.getByRole("button", { name: "Vérifier les lignes", exact: true }).click();
      const draftCreated = await draftResponse;
      expect(draftCreated.status()).toBe(201);
      const payload = await draftCreated.json();
      expect(payload).toMatchObject({ status: "draft", totalRows: 3 });
      draftId = payload.id as string;
      await expect(page.getByRole("heading", { level: 2, name: "Vérifier et corriger les lignes", exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page);
    });
    expect(created.calls.filter((call) => call === "POST /member-imports/drafts")).toHaveLength(1);
    expect(created.calls.filter((call) => call === "GET /member-imports/drafts/:id")).toHaveLength(1);
    expect(draftId, "the draft is created before selecting rows").toBeTruthy();

    acceptance.harness.adminSql(`
      INSERT INTO app.gym_subscriptions (id, organization_id, plan_name, starts_at, member_limit)
      VALUES ('${subscriptionId}', '${owner.organizationId}', 'Test import', now() - interval '1 hour', ${activeCount + 2});
      INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, phone, status)
      VALUES ('${colleagueId}', '${owner.organizationId}', '${site.id}', 'Bilal', 'Collegue ${stamp}', '${duplicatePhone}', 'active');
    `);

    const trigger = page.getByRole("button", { name: "Importer les membres", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Importer les membres ?" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("3 lignes sélectionnées seront enregistrées comme membres. Une formule et une date de fin donnent un abonnement repris de votre ancien fichier, sans paiement ; les autres lignes restent sans abonnement.");
    await expectNoHorizontalOverflow(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();

    const confirmResponse = page.waitForResponse((response) =>
      response.request().method() === "POST"
      && new URL(response.url()).pathname === `/dashboard/members/import/drafts/${draftId}/import`);
    let firstResult: Record<string, unknown> = {};
    const confirmed = await measure("confirm import", async () => {
      await dialog.getByRole("button", { name: "Confirmer l’import", exact: true }).press("Enter");
      const response = await confirmResponse;
      expect(response.status()).toBe(200);
      firstResult = await response.json() as Record<string, unknown>;
      expect(firstResult).toMatchObject({
        draftId,
        siteId: site.id,
        siteName: site.name,
        status: "importing",
        running: false,
        canContinue: false,
        blockedReason: "MEMBER_LIMIT_REACHED",
        expired: false,
        counts: { imported: 1, refused: 1, skipped: 0, waiting: 1 },
        freePlaces: { memberLimit: activeCount + 2, membersUsed: activeCount + 2, freePlaces: 0 },
        refusedCsvAvailable: true,
      });
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Résultat de l’import", exact: true })).toBeVisible();
      await expect(page.getByText("Import en pause").first()).toBeVisible();
      await expect(page.getByText(/La limite de membres de la salle est atteinte/)).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "2 sur 3 lignes traitées" })).toBeVisible();
      const stat = (name: string) => page.locator("dl > div").filter({ has: page.locator("dt", { hasText: name }) }).locator("dd");
      await expect(stat("Membres enregistrés")).toHaveText("1");
      await expect(stat("Lignes refusées")).toHaveText("1");
      await expect(stat("En attente")).toHaveText("1");
      await expect(stat("Ignorées")).toHaveText("0");
      await expect(page.getByRole("link", { name: "Télécharger les lignes refusées (CSV)", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Continuer", exact: true })).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
    });
    expect(confirmed.calls).toEqual(["POST /member-imports/drafts/:id/import"]);
    expect(firstResult.confirmedAt).toEqual(expect.any(String));
    expect(firstResult.expiresAt).toEqual(expect.any(String));
    expect(new Date(firstResult.expiresAt as string).getTime() - new Date(firstResult.confirmedAt as string).getTime()).toBe(7 * 24 * 60 * 60 * 1000);

    const csvDownload = await measure("download refused rows CSV", async () => {
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("link", { name: "Télécharger les lignes refusées (CSV)", exact: true }).click(),
      ]);
      expect(download.suggestedFilename()).toBe("lignes-refusees-import-membres.csv");
      const path = await download.path();
      expect(path, "the refused rows CSV downloads to a real file").toBeTruthy();
      const content = await readFile(path!, "utf8");
      expect(content.startsWith("\uFEFF")).toBe(true);
      expect(content.trimEnd().split("\r\n")).toHaveLength(2);
      expect(content).toContain('"Ligne";"Nom complet";"Téléphone";"Email";"Formule";"Date de fin";"Motif"');
      expect(content).toContain(`"2";"${duplicateName}";"'${duplicatePhone}";"doublon.${stamp}@example.test";"";"";"Membre déjà existant (même téléphone ou nom proche)"`);
      expect(content).not.toContain(importedName);
      expect(content).not.toContain(waitingName);
    });
    expect(csvDownload.calls).toEqual(["GET /member-imports/drafts/:id/refused.csv"]);

    await settled(completions);
    const pausedIdle = recorder.mark();
    await recorder.settle();
    expect(recorder.requests(pausedIdle), "a paused import waits for Actualiser or Continuer").toEqual([]);

    acceptance.harness.adminSql(`UPDATE app.gym_subscriptions SET member_limit = ${activeCount + 3} WHERE id = '${subscriptionId}'`);
    const refreshed = await measure("refresh result", async () => {
      await page.getByRole("button", { name: "Actualiser", exact: true }).click();
      await expect(page.getByText("Import à continuer").first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Continuer", exact: true })).toBeVisible();
      await expect(page.getByText(/La limite de membres de la salle est atteinte/)).toHaveCount(0);
    });
    expect(refreshed.calls).toEqual(["GET /member-imports/drafts/:id/result"]);

    const continueResponse = page.waitForResponse((response) =>
      response.request().method() === "POST"
      && new URL(response.url()).pathname === `/dashboard/members/import/drafts/${draftId}/continue`);
    const continued = await measure("continue import", async () => {
      await page.getByRole("button", { name: "Continuer", exact: true }).click();
      const response = await continueResponse;
      expect(response.status()).toBe(200);
      const payload = await response.json();
      expect(payload).toMatchObject({
        draftId,
        status: "imported",
        running: false,
        canContinue: false,
        blockedReason: null,
        expired: false,
        counts: { imported: 2, refused: 1, skipped: 0, waiting: 0 },
        freePlaces: { memberLimit: activeCount + 3, membersUsed: activeCount + 3, freePlaces: 0 },
      });
      expect(payload.expiresAt).toBe(firstResult.expiresAt);
      await expect(page.getByText("Import terminé").first()).toBeVisible();
      await expect(page.getByText("2 membres enregistrés, 1 ligne refusée.", { exact: false })).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "3 sur 3 lignes traitées" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Continuer", exact: true })).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
    });
    expect(continued.calls).toEqual(["POST /member-imports/drafts/:id/continue"]);

    const direct = await measure("open result directly", async () => {
      const response = await page.goto(scoped(`/dashboard/members/import?result=${draftId}`));
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByText("Import terminé").first()).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "3 sur 3 lignes traitées" })).toBeVisible();
      await expect(page.getByText("2 membres enregistrés, 1 ligne refusée.", { exact: false })).toBeVisible();
    });
    expect(direct.calls.filter((call) => call === "GET /member-imports/drafts/:id/result")).toHaveLength(1);
    expect(direct.calls).not.toContain("GET /member-imports/drafts");

    await settled(completions);
    const idleMark = recorder.mark();
    await recorder.settle();
    expect(recorder.requests(idleMark), "the result page does not poll").toEqual([]);

    const bell = page.getByRole("button", { name: /^Notifications/ });
    await expect(bell).toBeVisible();
    await bell.click();
    const panel = page.getByRole("dialog", { name: "Notifications" });
    const notification = panel.getByRole("link", { name: /Import terminé : 2 membres enregistrés, 1 ligne refusée\./ });
    await expect(notification).toBeVisible();
    await expect(notification).toHaveAttribute("href", `/dashboard/members/import?organization=${owner.organizationId}&result=${draftId}`);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await page.goto(scoped("/dashboard/members"));
    await expect(page.getByRole("heading", { level: 1, name: "Membres", exact: true })).toBeVisible();
    await bell.click();
    await notification.click();
    await test.step("the notification opens the full import result page", async () => {
      await expect(page.getByRole("heading", { level: 1, name: "Importer des membres" })).toBeVisible();
      await expect(page.getByText("2 membres enregistrés, 1 ligne refusée.", { exact: false }).first()).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });
    await expect.poll(() => acceptance.harness.queryRows(`
      SELECT read_at IS NOT NULL AS read FROM app.staff_notifications
      WHERE organization_id = '${owner.organizationId}' AND event_key = 'member_import.completed:${draftId}'
    `)).toEqual([{ read: true }]);

    const history = await measure("open history", async () => {
      const response = await page.goto(scoped("/dashboard/history"));
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole("heading", { level: 1, name: "Historique", exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page);
    });
    expect(history.calls.filter((call) => call === "GET /history")).toHaveLength(1);
    const historyRow = page.getByRole("row", { name: /a importé 2 membres \(1 ligne refusée\)/ });
    await expect(historyRow).toBeVisible();
    await expect(historyRow).toContainText("Membres importés : 2");
    await expect(historyRow).toContainText("Lignes refusées : 1");
    await expect(historyRow).toContainText("Lignes ignorées : 0");
    await expect(historyRow).toContainText("Lignes en attente : 0");

    expect(measurements.every((entry) => entry.failed === 0)).toBe(true);
    await testInfo.attach("member-import-confirm-request-budget.json", {
      body: JSON.stringify({ project: testInfo.project.name, activeCount, measurements }, null, 2),
      contentType: "application/json",
    });
  } finally {
    stop();
    apiSink.recorder = undefined;
    const cleanupDraft = draftId ? `
      DELETE FROM app.member_import_rows WHERE organization_id = '${owner.organizationId}' AND draft_id = '${draftId}';
      DELETE FROM app.staff_notifications WHERE organization_id = '${owner.organizationId}' AND event_key = 'member_import.completed:${draftId}';
      DELETE FROM private.audit_event_personal_values WHERE event_id IN (SELECT id FROM private.audit_events WHERE organization_id = '${owner.organizationId}' AND resource_type = 'member_import' AND resource_id = '${draftId}');
      DELETE FROM private.audit_events WHERE organization_id = '${owner.organizationId}' AND resource_type = 'member_import' AND resource_id = '${draftId}';
    ` : "";
    const deleteDraft = draftId ? `
      DELETE FROM app.member_import_drafts WHERE organization_id = '${owner.organizationId}' AND id = '${draftId}';
    ` : "";
    acceptance.harness.adminSql(`
      ${cleanupDraft}
      DELETE FROM app.staff_notifications WHERE organization_id = '${owner.organizationId}' AND event_key LIKE 'member_limit.threshold:%' AND created_at >= '${startedAt}'::timestamptz;
      DELETE FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id IN (SELECT id FROM app.customers WHERE organization_id = '${owner.organizationId}' AND phone IN ('${duplicatePhone}', '${importedPhone}', '${waitingPhone}'));
      DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND phone IN ('${duplicatePhone}', '${importedPhone}', '${waitingPhone}');
      ${deleteDraft}
      DELETE FROM app.gym_subscriptions WHERE id = '${subscriptionId}';
    `);
  }
});
