import { randomUUID } from "node:crypto";
import { expect, ownerFunctionalTest as test } from "./journey-fixtures.ts";

import {
  JOURNEY_ORGANIZATIONS,
  JOURNEY_SITES,
  LOCAL_WEB_URL,
} from "./local-harness.ts";
import { addMemberControl, membersUrl } from "./browser-steps.ts";

function newPlanUrl(organizationId: string): string {
  return `${LOCAL_WEB_URL}/dashboard/plans/new?organization=${organizationId}`;
}

test.describe("form validation layers", () => {
  test("member creation keeps native required validation in the browser", async ({
    acceptance,
    page,
  }) => {
    const stamp = randomUUID();
    const lastName = `Native${stamp}`;
    expect(acceptance.harness.queryRows(
      `SELECT id FROM app.customers WHERE organization_id = '${JOURNEY_ORGANIZATIONS.primary.id}' AND last_name = '${lastName}'`,
    ), "the native-validation member does not exist before submission").toHaveLength(0);

    await page.goto(membersUrl(JOURNEY_ORGANIZATIONS.primary.id));
    await addMemberControl(page).click();
    const dialog = page.getByRole("dialog", { name: "Ajouter un membre" });
    await dialog.getByLabel("Site", { exact: true }).selectOption(JOURNEY_SITES.primary.id);
    await dialog.getByLabel("Nom", { exact: true }).fill(lastName);
    await test.step("submit with the required first name missing", async () => {
      await dialog.getByRole("button", { name: "Ajouter le membre" }).click();
      await expect(
        dialog,
        "native validation keeps the dialog open instead of dispatching",
      ).toBeVisible();
      await expect(
        page,
        "native validation never leaves the list",
      ).toHaveURL(membersUrl(JOURNEY_ORGANIZATIONS.primary.id));
      await expect(
        dialog.getByRole("alert"),
        "no server message appears when the browser blocks the submit",
      ).toHaveCount(0);
      const valueMissing = await dialog
        .getByLabel("Prénom", { exact: true })
        .evaluate((element) => {
          if (!(element instanceof HTMLInputElement)) {
            throw new Error("Expected the first name control to be an input");
          }
          return element.validity.valueMissing;
        });
      expect(valueMissing, "the first name control reports its missing value").toBe(true);
    });
    const stored = acceptance.harness.queryRows(
      `SELECT id FROM app.customers WHERE organization_id = '${JOURNEY_ORGANIZATIONS.primary.id}' AND last_name = '${lastName}'`,
    );
    expect(stored.length, "the blocked submit wrote no member row").toBe(0);
  });

  test("plan creation preserves invalid price input and blocks submission", async ({
    acceptance,
    page,
  }) => {
    const stamp = randomUUID();
    const planName = `NativePlan${stamp}`;
    expect(acceptance.harness.queryRows(
      `SELECT id FROM app.membership_plans WHERE organization_id = '${JOURNEY_ORGANIZATIONS.primary.id}' AND name = '${planName}'`,
    ), "the native-validation plan does not exist before submission").toHaveLength(0);

    await page.goto(newPlanUrl(JOURNEY_ORGANIZATIONS.primary.id));
    await page.getByLabel("Nom de la formule").fill(planName);
    const duration = page.getByLabel("Durée (mois)");
    await expect(duration).toHaveAccessibleDescription("Maximum : 2 ans.");
    await duration.fill("0");
    await expect(duration).not.toHaveJSProperty("validationMessage", "");
    await duration.fill("25");
    await expect(duration).toHaveValue("24");
    await expect(duration).toHaveJSProperty("validationMessage", "");
    const price = page.getByLabel("Prix");
    await price.pressSequentially("a12e.3");
    await expect(price).toHaveValue("a12e.3");
    await expect(price).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("button", { name: "Ajouter la formule" })).toBeDisabled();
    await price.fill("12.345");
    await expect(price).toHaveValue("12.345");
    await expect(price).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("button", { name: "Ajouter la formule" })).toBeDisabled();
    await expect(page.getByLabel("Devise")).toHaveValue("MAD");
    await expect(page.getByLabel("Devise")).not.toBeEditable();
    await expect(page.getByText("Tous les prix sont en dirhams marocains (MAD).", { exact: true })).toBeVisible();
    await price.focus();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Statut", { exact: true }), "Tab skips fixed Currency and focuses Status").toBeFocused();
    await expect(page).toHaveURL(newPlanUrl(JOURNEY_ORGANIZATIONS.primary.id));
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
    const stored = acceptance.harness.queryRows(
      `SELECT id FROM app.membership_plans WHERE organization_id = '${JOURNEY_ORGANIZATIONS.primary.id}' AND name = '${planName}'`,
    );
    expect(stored.length, "the blocked submit wrote no plan row").toBe(0);
  });

  test("plan server parsing rejects invalid data and recovers after correction", async ({
    acceptance,
    page,
  }) => {
    const stamp = randomUUID();
    const planName = `ServerPlan${stamp}`;
    const primary = JOURNEY_ORGANIZATIONS.primary;
    expect(acceptance.harness.queryRows(
      `SELECT id FROM app.membership_plans WHERE organization_id = '${primary.id}' AND name = '${planName}'`,
    ), "the server-validation plan does not exist before submission").toHaveLength(0);
    try {
      await page.goto(newPlanUrl(primary.id));
      const form = page.locator("form").filter({
        has: page.getByRole("button", { name: "Ajouter la formule", exact: true }),
      });
      await expect(form, "the plan submit identifies one target form").toHaveCount(1);
      await page.getByLabel("Nom de la formule").fill(planName);
      await page.getByLabel("Durée (mois)").fill("6");
      const price = page.getByLabel("Prix");
      const submit = page.getByRole("button", { name: "Ajouter la formule" });
      await price.fill("12.34");
      await expect(submit).toBeEnabled();
      await test.step("submit an invalid price past client validation", async () => {
        await price.evaluate((element) => {
          if (!(element instanceof HTMLInputElement)) {
            throw new Error("Expected the price control to be an input");
          }
          element.value = "12.345";
        });
        await submit.click();
        await expect(
          form.getByRole("alert"),
          "the server explains the invalid price",
        ).toHaveText("Utilisez 2 décimales au maximum. Les séparateurs de milliers ne sont pas acceptés.", {
          timeout: 30_000,
        });
        await expect(
          page,
          "the denied parse never leaves the creation page",
        ).toHaveURL(newPlanUrl(primary.id));
        await expect(
          page.getByRole("button", { name: "Ajouter la formule" }),
          "the submit control is interactive again after the denial",
        ).toBeEnabled();
      });
      const denied = acceptance.harness.queryRows(
        `SELECT id FROM app.membership_plans WHERE organization_id = '${primary.id}' AND name = '${planName}'`,
      );
      expect(denied.length, "the denied parse wrote no plan row").toBe(0);
      await test.step("create with a whole-number price and a 24-month duration", async () => {
        await page.getByLabel("Nom de la formule").fill(planName);
        await page.getByLabel("Durée (mois)").fill("24");
        await page.getByLabel("Prix").fill("200");
        await page.getByRole("button", { name: "Ajouter la formule" }).click();
        await expect(
          page,
          "the corrected create returns to the plans list",
        ).toHaveURL(
          ({ pathname, searchParams }) => pathname === "/dashboard/plans" && searchParams.get("organization") === primary.id,
          { timeout: 30_000 },
        );
        await expect(
          page.getByRole("status").filter({ hasText: "Formule créée :" }),
          "the plans list confirms the created plan",
        ).toHaveText(`Formule créée : ${planName}`);
        const createdRow = page.locator("li", { hasText: planName }).first();
        await expect(createdRow, "the corrected create stored its record").toBeVisible();
        await expect(createdRow).toContainText("200,00 MAD");
        await expect(createdRow).toContainText("24 mois");
        expect(acceptance.harness.queryRows(
          `SELECT price::text FROM app.membership_plans WHERE organization_id = '${primary.id}' AND name = '${planName}'`,
        )).toEqual([{ price: "200.00" }]);
      });
    } finally {
      acceptance.harness.adminSql(
        `DELETE FROM app.membership_plans WHERE organization_id = '${primary.id}' AND name = '${planName}';`,
      );
    }
  });
});
