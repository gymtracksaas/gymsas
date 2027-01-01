import { test as base, expect } from "./journey-fixtures.ts";
import { signIn, signOut } from "./browser-steps.ts";
import {
  JOURNEY_FIXTURES,
  JOURNEY_ORGANIZATIONS,
  JOURNEY_SITES,
} from "./local-harness.ts";
import { captureProofScreenshot } from "../proof-screenshot.ts";

const test = base.extend<
  {},
  {
    traffic: {
      failNext: boolean;
      failCopy: boolean;
      copyStatuses: number[];
      release?: () => void;
      holdNext: boolean;
      paths: string[];
    };
  }
>({
  traffic: [
    { failNext: false, failCopy: false, copyStatuses: [], holdNext: false, paths: [] },
    { scope: "worker" },
  ],
  webApiResponseCompletion: async ({ traffic }, use) => {
    await use(({ method, path, status }) => {
      if (method === "POST" && path === "/staff-schedule/copy") traffic.copyStatuses.push(status);
    });
  },
  webApiResponseStatus: async ({ traffic }, use) => {
    await use(async ({ method, path }) => {
      if (!path.startsWith("/staff-schedule")) return;
      traffic.paths.push(method + " " + path);
      if (traffic.failCopy && method === "POST" && path === "/staff-schedule/copy") {
        traffic.failCopy = false;
        return 503;
      }
      if (traffic.holdNext) {
        traffic.holdNext = false;
        await new Promise<void>((resolve) => {
          traffic.release = resolve;
        });
      }
      if (traffic.failNext) {
        traffic.failNext = false;
        return 503;
      }
    });
  },
});

test("owner creates and copies a weekly schedule; manager reads on phone", async ({
  page,
  acceptance,
  traffic,
}, testInfo) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("requestfailed", (request) => {
    if (!request.failure()?.errorText.includes("ERR_ABORTED"))
      browserErrors.push(request.failure()?.errorText ?? "request failed");
  });
  page.on("response", (response) => {
    if (response.status() >= 500)
      browserErrors.push("HTTP " + response.status());
  });
  const org = JOURNEY_ORGANIZATIONS.primary.id,
    site = JOURNEY_SITES.primary.id,
    manager = JOURNEY_FIXTURES.manager;
  acceptance.harness.adminSql(
    `UPDATE app.staff_memberships SET display_name='Manager QA' WHERE id='${manager.staffMembershipId}'`,
  );
  const path = (week: string) =>
    `/dashboard/schedule?organization=${org}&site=${site}&week=${week}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, JOURNEY_FIXTURES.owner);
  await page.goto(path("2027-01-04"));
  await expect(
    page.getByRole("button", { name: "Activer le planning" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Activer le planning" }).click();
  await expect(
    page.getByText("Aucun horaire pour cette semaine."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Ajouter un horaire" }).click();
  await page
    .getByRole("combobox", { name: "Personne", exact: true })
    .selectOption(manager.staffMembershipId);
  await page.getByLabel("Début", { exact: true }).fill("18:00");
  await page.getByLabel("Fin", { exact: true }).fill("01:00");
  await page.getByLabel("Chaque semaine", { exact: true }).check();
  traffic.holdNext = true;
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  try {
    await expect(
      page.getByRole("status").filter({ hasText: "Chargement" }),
    ).toBeVisible();
  } finally {
    await expect.poll(() => typeof traffic.release).toBe("function");
    traffic.release?.();
  }
  await expect(
    page
      .getByText("18:00 – 01:00 (+1 j)", { exact: true })
      .filter({ visible: true }),
  ).toHaveCount(1);
  await captureProofScreenshot(page, testInfo, "staff-schedule-desktop");
  traffic.failNext = true;
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Planning indisponible" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page
      .getByText("18:00 – 01:00 (+1 j)", { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  await page.goto(path("2027-01-11"));
  const copyButton = page.getByRole("button", { name: "Copier la semaine précédente" });
  await copyButton.click();
  await expect.poll(() => traffic.copyStatuses).toEqual([201]);
  await expect(copyButton).toBeEnabled();
  await expect(
    page
      .getByText("18:00 – 01:00 (+1 j)", { exact: true })
      .filter({ visible: true }),
  ).toHaveCount(1);
  await expect
    .poll(() =>
      Number(
        acceptance.harness.queryRows(
          `SELECT count(*)::int AS count FROM app.staff_schedule_shifts WHERE organization_id='${org}' AND staff_membership_id='${manager.staffMembershipId}'`,
        )[0]?.count,
      ),
    )
    .toBe(1);
  traffic.failCopy = true;
  await copyButton.click();
  await expect(page.getByRole("alert").filter({ hasText: "Résultat incertain" })).toBeVisible();
  expect(traffic.copyStatuses).toEqual([201, 503]);
  await expect(copyButton).toHaveCount(0);
  await page.getByRole("button", { name: "Recharger le planning" }).click();
  await expect(copyButton).toBeVisible();
  await signOut(page);
  await signIn(page, manager);
  await page.goto(path("2027-01-11"));
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(
      page
        .getByText("18:00 – 01:00 (+1 j)", { exact: true })
        .filter({ visible: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Ajouter un horaire" }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await captureProofScreenshot(page, testInfo, `staff-schedule-${width}`);
  }
  expect(browserErrors).toEqual([]);
  await testInfo.attach("feature-requests", {
    body: JSON.stringify(traffic.paths),
    contentType: "application/json",
  });
});
