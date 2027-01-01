import { test as base, expect } from "./journey-fixtures.ts";
import { signIn, signOut } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, JOURNEY_ORGANIZATIONS } from "./local-harness.ts";
import { captureProofScreenshot } from "../proof-screenshot.ts";

const test = base.extend<
  {},
  {
    traffic: {
      failNext: boolean;
      release?: () => void;
      holdNext: boolean;
      paths: string[];
    };
  }
>({
  traffic: [
    { failNext: false, holdNext: false, paths: [] },
    { scope: "worker" },
  ],
  webApiResponseStatus: async ({ traffic }, use) => {
    await use(async ({ method, path }) => {
      if (!path.startsWith("/member-answers/")) return;
      traffic.paths.push(method + " " + path);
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

test("member answer history and confirmed reason reach the owner on desk and phone", async ({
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
    member = JOURNEY_FIXTURES.scopedStaff.memberId;
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, JOURNEY_FIXTURES.manager);
  await page.goto(`/dashboard/members/${member}?organization=${org}`);
  traffic.holdNext = true;
  await page
    .getByRole("button", { name: "Réponse du membre", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Réponse du membre" });
  try {
    await expect(dialog.getByRole("status")).toBeVisible();
  } finally {
    await expect.poll(() => typeof traffic.release).toBe("function");
    traffic.release?.();
  }
  await expect(dialog.getByText("Aucune réponse enregistrée.")).toBeVisible();
  await dialog
    .getByRole("combobox", { name: "Réponse", exact: true })
    .selectOption("returns_soon");
  await dialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(dialog.getByText(/Revient bientôt ·/)).toBeVisible();
  await captureProofScreenshot(page, testInfo, "member-answer-desktop");
  await dialog
    .getByRole("combobox", { name: "Réponse", exact: true })
    .selectOption("not_returning");
  await dialog.getByLabel("Motif (facultatif)").selectOption("moved");
  await dialog
    .getByLabel("Confirmer la réponse et prévenir le responsable")
    .check();
  await dialog.getByRole("button", { name: "Enregistrer" }).click();
  await expect(dialog.getByText(/Ne revient pas ·/)).toBeVisible();
  expect(
    acceptance.harness.queryRows(
      `SELECT archived_at IS NULL AS active FROM app.customers WHERE id='${member}'`,
    )[0]?.active,
  ).toBe(true);
  await dialog.getByRole("button", { name: "Fermer" }).click();
  await page.reload();
  traffic.failNext = true;
  await page
    .getByRole("button", { name: "Réponse du membre", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Impossible de charger les réponses",
  );
  await dialog.getByRole("button", { name: "Réessayer" }).click();
  await expect(dialog.getByText(/Ne revient pas ·/)).toBeVisible();
  await dialog.getByRole("button", { name: "Fermer" }).click();
  await signOut(page);
  await signIn(page, JOURNEY_FIXTURES.owner);
  await page.goto(`/dashboard/members/${member}?organization=${org}`);
  await page
    .getByRole("button", { name: "Réponse du membre", exact: true })
    .click();
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(
      dialog.getByRole("button", { name: "Archiver", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await captureProofScreenshot(page, testInfo, `member-answer-${width}`);
  }
  await dialog.getByRole("combobox", { name: "Réponse", exact: true }).selectOption("not_returning");
  const direct = dialog.getByLabel("Confirmer aussi si un abonnement est en cours");
  await direct.check();
  await expect(dialog.getByLabel("Confirmer si abonnement en cours")).not.toBeChecked();
  await dialog.getByLabel("Confirmer si abonnement en cours").check();
  await expect(direct).not.toBeChecked();
  await dialog.getByRole("button", { name: "Archiver", exact: true }).click();
  await expect
    .poll(
      () =>
        acceptance.harness.queryRows(
          `SELECT archived_at IS NOT NULL AS archived FROM app.customers WHERE id='${member}'`,
        )[0]?.archived,
    )
    .toBe(true);
  await page.goto(`/dashboard/gym/departures?organization=${org}`);
  await expect(page.getByText("Déménagement", { exact: false })).toBeVisible();
  await captureProofScreenshot(page, testInfo, "member-departures");
  expect(browserErrors).toEqual([]);
  await testInfo.attach("feature-requests", {
    body: JSON.stringify(traffic.paths),
    contentType: "application/json",
  });
});
