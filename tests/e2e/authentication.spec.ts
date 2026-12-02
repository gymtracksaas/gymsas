import { expect, test } from "./smoke-fixtures";

test("AUTH-04 anonymous dashboard request returns to login without arbitrary redirect", async ({
  page,
}) => {
  await page.goto("/dashboard?entry=login&next=https://untrusted.invalid");
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("heading", { name: "Sign in", exact: true }),
  ).toBeVisible();
});

const protectedBrowserRoutes = [
  "/start",
  "/select-organization",
  "/no-access",
  "/no-sites",
  "/onboarding/first-site",
  "/admin/applications",
  "/admin/organizations/new",
  "/dashboard/members/new",
  "/dashboard/plans/new",
  "/dashboard/memberships/new",
  "/dashboard/roles/new",
  "/dashboard/staff",
] as const;

for (const path of protectedBrowserRoutes) {
  test(`AUTH-04 anonymous navigation to ${path} goes to sign-in`, async ({
    page,
  }) => {
    await page.goto(`${path}?next=https://untrusted.invalid`);
    await expect(page).toHaveURL(/\/login$/);
    await expect(
      page.getByRole("heading", { name: "Sign in", exact: true }),
    ).toBeVisible();
  });
}

for (const status of [400, 429]) {
  test(`${status === 429 ? "AUTH-11" : "AUTH-02/AUTH-10"} provider ${status} is a safe recoverable error @simulated-error`, async ({
    page,
  }) => {
    let intercepted = 0;
    let releaseProvider!: () => void;
    const provider = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    await page.route("**/auth/v1/token?**", async (route) => {
      intercepted += 1;
      await provider;
      await route.fulfill({
        status,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify({
          code:
            status === 429 ? "over_request_rate_limit" : "invalid_credentials",
          message: "PRIVATE_PROVIDER_DETAIL",
        }),
      });
    });
    await page.goto("/login");
    await page
      .getByLabel("Email", { exact: true })
      .fill("qa-invalid@example.invalid");
    await page
      .getByLabel("Password", { exact: true })
      .fill("synthetic-invalid-password");
    try {
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "Signing in…" })).toBeAttached();
      await expect(page.getByRole("button", { name: "Signing in…" })).toBeDisabled();
    } finally {
      releaseProvider();
    }
    await expect(
      page.getByRole("alert").filter({ hasText: "Sign-in failed" }),
    ).toHaveText("Sign-in failed: Invalid email or password.");
    await expect(
      page.getByRole("button", { name: "Sign in", exact: true }),
    ).toBeEnabled();
    await expect(page.locator("body")).not.toContainText(
      "PRIVATE_PROVIDER_DETAIL",
    );
    expect(intercepted).toBe(1);
    await expect(page).toHaveURL(/\/login$/);
  });
}

test("AUTH-07/REG-09 callback rejects missing code and ignores injected destination/provider text", async ({
  page,
}) => {
  const response = await page.goto(
    "/auth/callback?next=https://untrusted.invalid&error_description=PRIVATE_PROVIDER_DETAIL",
  );
  expect(response?.status()).toBe(400);
  await expect(
    page.getByRole("heading", { name: "Sign in could not be completed" }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText(
    "PRIVATE_PROVIDER_DETAIL",
  );
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page).toHaveURL(/\/login$/);
});
