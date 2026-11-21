import { randomUUID } from "node:crypto";
import { expect, test } from "./journey-fixtures.ts";

import {
  JOURNEY_FIXTURES,
  JOURNEY_ORGANIZATIONS,
  JOURNEY_SITES,
  LOCAL_WEB_URL,
  NO_ACTIVATED_ACTIONS,
} from "./local-harness.ts";
import { addMemberControl, membersUrl, signIn } from "./browser-steps.ts";

test.use({ activatedActions: NO_ACTIVATED_ACTIONS });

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
    await signIn(page, JOURNEY_FIXTURES.owner);
    await page.goto(membersUrl(JOURNEY_ORGANIZATIONS.primary.id));
    await addMemberControl(page).click();
    const dialog = page.getByRole("dialog", { name: "Add member" });
    await dialog.getByLabel("Site", { exact: true }).selectOption(JOURNEY_SITES.primary.id);
    await dialog.getByLabel("Last name", { exact: true }).fill(lastName);
    await test.step("submit with the required first name missing", async () => {
      await dialog.getByRole("button", { name: "Create member" }).click();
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
        .getByLabel("First name", { exact: true })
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

  test("plan creation keeps native price pattern validation in the browser", async ({
    acceptance,
    page,
  }) => {
    const stamp = randomUUID();
    const planName = `NativePlan${stamp}`;
    expect(acceptance.harness.queryRows(
      `SELECT id FROM app.membership_plans WHERE organization_id = '${JOURNEY_ORGANIZATIONS.primary.id}' AND name = '${planName}'`,
    ), "the native-validation plan does not exist before submission").toHaveLength(0);
    await signIn(page, JOURNEY_FIXTURES.owner);
    await page.goto(newPlanUrl(JOURNEY_ORGANIZATIONS.primary.id));
    await page.getByLabel("Plan name").fill(planName);
    const duration = page.getByLabel("Duration (months)");
    await expect(duration).toHaveAccessibleDescription("Maximum: 2 years.");
    await duration.fill("0");
    await expect(duration).not.toHaveJSProperty("validationMessage", "");
    await duration.fill("25");
    await expect(duration).toHaveValue("24");
    await expect(duration).toHaveJSProperty("validationMessage", "");
    const price = page.getByLabel("Price");
    await price.pressSequentially("a12e.3");
    await expect(price).toHaveValue("12.3");
    await price.fill("12.345");
    await expect(page.getByLabel("Currency")).toHaveValue("MAD");
    await expect(page.getByLabel("Currency")).not.toBeEditable();
    await test.step("submit with a price the pattern rejects", async () => {
      await page.getByRole("button", { name: "Create plan" }).click();
      await expect(
        page,
        "native validation never leaves the creation page",
      ).toHaveURL(newPlanUrl(JOURNEY_ORGANIZATIONS.primary.id));
      await expect(
        page.getByRole("button", { name: "Create plan" }),
        "the creation control stays available",
      ).toBeVisible();
      await expect(
        page.getByRole("main").getByRole("alert"),
        "no server message appears when the browser blocks the submit",
      ).toHaveCount(0);
      const patternMismatch = await page.getByLabel("Price").evaluate((element) => {
        if (!(element instanceof HTMLInputElement)) {
          throw new Error("Expected the price control to be an input");
        }
        return element.validity.patternMismatch;
      });
      expect(patternMismatch, "the price control reports its pattern mismatch").toBe(true);
    });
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
      await signIn(page, JOURNEY_FIXTURES.owner);
      await page.goto(newPlanUrl(primary.id));
      const form = page.locator("form").filter({
        has: page.getByRole("button", { name: "Create plan", exact: true }),
      });
      await expect(form, "the plan submit identifies one target form").toHaveCount(1);
      await form.evaluate((element) => element.setAttribute("noValidate", ""));
      await page.getByLabel("Plan name").fill(planName);
      await page.getByLabel("Duration (months)").fill("6");
      await page.getByLabel("Price").fill("12.345");
      await test.step("submit the invalid price past native validation", async () => {
        await page.getByRole("button", { name: "Create plan" }).click();
        await expect(
          form.getByRole("alert"),
          "the server parse names the invalid plan details",
        ).toHaveText("Enter a valid name, duration, price, currency, and status.", {
          timeout: 30_000,
        });
        await expect(
          page,
          "the denied parse never leaves the creation page",
        ).toHaveURL(newPlanUrl(primary.id));
        await expect(
          page.getByRole("button", { name: "Create plan" }),
          "the submit control is interactive again after the denial",
        ).toBeEnabled();
      });
      const denied = acceptance.harness.queryRows(
        `SELECT id FROM app.membership_plans WHERE organization_id = '${primary.id}' AND name = '${planName}'`,
      );
      expect(denied.length, "the denied parse wrote no plan row").toBe(0);
      await test.step("create with a whole-number price and a 24-month duration", async () => {
        await form.evaluate((element) => element.removeAttribute("noValidate"));
        await page.getByLabel("Plan name").fill(planName);
        await page.getByLabel("Duration (months)").fill("24");
        await page.getByLabel("Price").fill("200");
        await page.getByRole("button", { name: "Create plan" }).click();
        await expect(
          page,
          "the corrected create lands on its detail page",
        ).toHaveURL(/\/dashboard\/plans\/[0-9a-f-]{36}/, { timeout: 30_000 });
        await expect(
          page.getByRole("heading", { name: planName }),
          "the corrected create stored its record",
        ).toBeVisible();
        await expect(page.getByText("200.00 MAD", { exact: true })).toBeVisible();
        await expect(page.getByText("24 months", { exact: true })).toBeVisible();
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
