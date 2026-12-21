import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { escapeRegExp } from "./escape-regexp.ts";

/**
 * The Platform Admin application review journey (GYM-77).
 *
 * The journey runs against the built web application, the real API and the
 * restricted runtime database of a disposable PostgreSQL 17 cluster, with
 * identities the run owns. The browser, the API, the SQL and the audit trail
 * are the real ones; only the identity provider is a local double, because a
 * shared DEV Auth project is not reachable from an acceptance run.
 */

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "";
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "";
const SECOND_ADMIN_EMAIL = process.env.E2E_SECOND_ADMIN_EMAIL ?? "";
const NON_ADMIN_EMAIL = process.env.E2E_NON_ADMIN_EMAIL ?? "";
const ADMIN_SUBJECT = process.env.E2E_ADMIN_SUBJECT ?? "";
const API = process.env.E2E_API_BASE_URL ?? "http://127.0.0.1:3101";
const API_PID_FILE = process.env.E2E_API_PID_FILE ?? "";

let applicationCounter = 0;

function nextKey(): string {
  applicationCounter += 1;
  return `50000000-0000-4000-8000-${String(applicationCounter).padStart(12, "0")}`;
}

/** A public submission through the real intake API, with its own quota bucket. */
async function submitApplication(): Promise<string> {
  applicationCounter += 1;
  const email = `applicant.${applicationCounter}@example.invalid`;
  const response = await fetch(`${API}/demo-requests`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": nextKey(),
      // One trusted proxy hop, so every submission owns its own quota bucket.
      "x-forwarded-for": `198.51.100.${applicationCounter}`,
    },
    body: JSON.stringify({
      fullName: "Salma El Amrani",
      email,
      phone: "+212612345678",
      gymName: "Atlas Gym",
    }),
  });
  expect([200, 201]).toContain(response.status);
  return email;
}

async function signIn(page: Page, email: string): Promise<void> {
  if (process.env.E2E_JOURNEY_DEBUG === "1") {
    page.on("console", (message) => console.error(`[browser] ${message.type()}: ${message.text()}`));
    page.on("requestfailed", (request) =>
      console.error(`[browser] request failed: ${request.method()} ${request.url()}`),
    );
  }
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/(start|dashboard|admin|select-organization)(?:\?|$)/);
}

/** Open the detail of the application with this address. */
async function openApplication(page: Page, email: string): Promise<void> {
  await page.goto("/admin/applications");
  const row = page.getByRole("row", { name: new RegExp(escapeRegExp(email)) });
  await row.getByRole("link", { name: "Review" }).click();
  await expect(page.getByRole("heading", { name: "Application", exact: true })).toBeVisible();
}

test.describe("the Platform Admin application review", () => {
  test("the queue lists the submitted fields and the detail survives a refresh", async ({ page }) => {
    const email = await submitApplication();
    await signIn(page, ADMIN_EMAIL);

    await page.goto("/admin/applications");
    await expect(page.getByRole("heading", { name: "Applications" })).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByText("Salma El Amrani").first()).toBeVisible();
    await expect(page.getByText("Pending review").first()).toBeVisible();

    await openApplication(page, email);
    await expect(page.getByText("Atlas Gym")).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Application", exact: true })).toBeVisible();
    await expect(page.getByText("Atlas Gym")).toBeVisible();
  });

  test("the confirmation opens without deciding and Cancel sends no mutation", async ({ page }) => {
    const email = await submitApplication();
    await signIn(page, ADMIN_EMAIL);
    await openApplication(page, email);

    await page.getByRole("button", { name: "Reject application" }).click();
    await expect(page.getByRole("group", { name: "Confirm rejection" })).toBeVisible();
    // The decision was not sent: the application is still pending.
    await expect(page.getByText("Pending review", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("group", { name: "Confirm rejection" })).toHaveCount(0);
    await expect(page.getByText("Pending review", { exact: true })).toBeVisible();
  });

  test("Confirming persists the rejection and shows the stored state, actor and time", async ({ page }) => {
    const email = await submitApplication();
    await signIn(page, ADMIN_EMAIL);
    await openApplication(page, email);

    await page.getByRole("button", { name: "Reject application" }).click();
    await page.getByRole("button", { name: "Confirm rejection" }).click();

    await expect(page.getByText("Rejected", { exact: true })).toBeVisible();
    await expect(page.getByText(ADMIN_SUBJECT, { exact: true })).toBeVisible();
    await expect(page.getByText("Not decided")).toHaveCount(0);
    // The decided application offers no further reject control.
    await expect(page.getByRole("button", { name: "Reject application" })).toHaveCount(0);
  });

  test("the pending state prevents a second submission of the same decision", async ({ page }) => {
    const email = await submitApplication();
    await signIn(page, ADMIN_EMAIL);
    await openApplication(page, email);
    await page.getByRole("button", { name: "Reject application" }).click();

    // Hold the server action open so the pending state is observable.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/admin/applications/**", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      await held;
      await route.continue();
    });

    await page.getByRole("button", { name: "Confirm rejection" }).click();
    await expect(page.getByRole("button", { name: "Rejecting…" })).toBeDisabled();
    release();
    await expect(page.getByText("Rejected", { exact: true })).toBeVisible();
  });

  test("two Admins produce one transition and the loser is told to review again", async ({ browser }) => {
    const email = await submitApplication();
    const first = await browser.newContext();
    const second = await browser.newContext();
    const firstPage = await first.newPage();
    const secondPage = await second.newPage();

    await signIn(firstPage, ADMIN_EMAIL);
    await signIn(secondPage, SECOND_ADMIN_EMAIL);

    await openApplication(firstPage, email);
    await expect(firstPage.getByText("Pending review", { exact: true })).toBeVisible();

    await openApplication(secondPage, email);
    await secondPage.getByRole("button", { name: "Reject application" }).click();
    await secondPage.getByRole("button", { name: "Confirm rejection" }).click();
    await expect(secondPage.getByText("Rejected", { exact: true })).toBeVisible();

    // The first Admin still holds the old decision version.
    await firstPage.getByRole("button", { name: "Reject application" }).click();
    await firstPage.getByRole("button", { name: "Confirm rejection" }).click();
    await expect(
      firstPage.getByText(/already decided|was decided|conflict/i).first(),
    ).toBeVisible();
    // The stored state is refreshed and nothing was decided twice.
    await expect(firstPage.getByText("Rejected", { exact: true })).toBeVisible();
    await expect(firstPage.getByRole("button", { name: "Reject application" })).toHaveCount(0);

    await first.close();
    await second.close();
  });

  test("approval preview can be cancelled without deciding", async ({ page }) => {
    const email = await submitApplication();
    await signIn(page, ADMIN_EMAIL);
    await openApplication(page, email);
    await page.getByRole("button", { name: "Approve application" }).click();
    await expect(page.getByRole("group", { name: "Confirm approval" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm approval" })).toBeFocused();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("group", { name: "Confirm approval" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Application details", exact: true }).getByText("Pending review", { exact: true }), "cancelling approval keeps the request pending").toBeVisible();
    await expect(page.getByRole("button", { name: "Approve application" })).toBeFocused();
  });

  test("a caller without Platform Admin access is denied, not shown a queue", async ({ page }) => {
    await submitApplication();
    await signIn(page, NON_ADMIN_EMAIL);
    await page.goto("/admin/applications");
    await expect(page).toHaveURL(/\/no-access/);
    await expect(page.getByRole("heading", { name: "Applications" })).toHaveCount(0);
  });

  test("a service failure is an unavailable state, never a denial", async ({ page }) => {
    await signIn(page, ADMIN_EMAIL);
    // The API is the only source of the Admin capability. Stopping it makes the
    // capability check fail, and the shell must say so instead of denying.
    const pid = Number(readFileSync(API_PID_FILE, "utf8").trim());
    process.kill(pid, "SIGTERM");
    await page.goto("/admin/applications");
    await expect(
      page.getByRole("heading", { name: "Admin access check is unavailable" }),
    ).toBeVisible();
    await expect(page).not.toHaveURL(/\/no-access/);
  });
});
