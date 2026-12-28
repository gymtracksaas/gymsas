import { randomInt, randomUUID } from "node:crypto";
import type { TestInfo } from "@playwright/test";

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
      DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND last_name = '${existingLast}';
    `);
  }
});
