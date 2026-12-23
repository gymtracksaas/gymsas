import { expect, test, type Page } from "@playwright/test";

type ReleaseAccount = { email: string; password: string };

const withOrganization = (path: string, organizationId?: string) =>
  organizationId ? `${path}?organization=${organizationId}` : path;

async function signIn(page: Page, { email, password }: ReleaseAccount): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(({ pathname, searchParams }) =>
    pathname === "/dashboard" && searchParams.get("entry") !== "login", { timeout: 30_000 });
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Log out", exact: true }).click();
  await expect(page).toHaveURL(({ pathname }) => pathname === "/");
  await page.goto("/dashboard/members");
  await expect(page).toHaveURL(({ pathname }) => pathname === "/login");
}

export async function checkOwnerJourney(page: Page, owner: ReleaseAccount, lastName: string, organizationId?: string): Promise<void> {
  await test.step("owner signs in", () => signIn(page, owner));

  await test.step("owner registers a member and collects cash", async () => {
    await page.goto(withOrganization("/dashboard/members/register", organizationId));
    await page.getByLabel("Site", { exact: true }).selectOption({ index: 1 });
    await page.getByLabel("Plan", { exact: true }).selectOption({ index: 1 });
    await page.getByLabel("First name", { exact: true }).fill("Release");
    await page.getByLabel("Last name", { exact: true }).fill(lastName);
    await page.getByRole("button", { name: "Confirm Cash Received" }).click();
    const receipt = page.getByRole("dialog", { name: "Member registered" });
    await expect(receipt).toBeVisible({ timeout: 30_000 });
    await receipt.getByRole("link", { name: "Open the member record" }).click();
  });

  const membershipPath = await test.step("the member and the membership are saved", async () => {
    await expect(page).toHaveURL(/\/dashboard\/members\/[0-9a-f-]{36}/);
    await page.reload();
    await expect(page.getByRole("heading", { name: `Release ${lastName}`, exact: true })).toBeVisible();
    const href = await page.getByRole("link", { name: /^View membership: / }).first().getAttribute("href");
    return new URL(href ?? "", page.url()).pathname;
  });

  await test.step("the member is in the list", async () => {
    await page.goto(withOrganization("/dashboard/members", organizationId));
    await expect(page.getByText(`Release ${lastName}`, { exact: true })).toBeVisible();
  });

  await test.step("the payment is in the cash list", async () => {
    await page.goto(withOrganization("/dashboard/payments", organizationId));
    await expect(page.getByRole("heading", { name: "Caisse", exact: true })).toBeVisible();
    await expect(page.locator(`a[href^="${membershipPath}?"]`).first()).toBeVisible();
  });

  await test.step("owner signs out and loses access", () => signOut(page));
}

export async function checkStaffJourney(page: Page, staff: ReleaseAccount, lastName: string, organizationId?: string): Promise<void> {
  await test.step("staff signs in and reads members", async () => {
    await signIn(page, staff);
    await page.goto(withOrganization("/dashboard/members", organizationId));
    await expect(page.getByText(`Release ${lastName}`, { exact: true })).toBeVisible();
  });

  await test.step("staff cannot collect cash", async () => {
    await page.goto(withOrganization("/dashboard/members/register", organizationId));
    await expect(page.getByRole("heading", { name: "Registration is unavailable" })).toBeVisible();
    await expect(page.getByText("Your role does not include cash collection.", { exact: false })).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm Cash Received" })).toHaveCount(0);
  });

  await test.step("staff cannot open the cash list", async () => {
    await page.goto(withOrganization("/dashboard/payments", organizationId));
    await expect(page.getByRole("heading", { name: "Accès refusé" })).toBeVisible();
  });
}
