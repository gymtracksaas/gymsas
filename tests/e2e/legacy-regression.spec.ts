import { expect, test } from "@playwright/test";

test("REG-12 login renders accessible labels, keyboard controls and no hydration failure", async ({
  page,
}) => {
  const runtimeErrors: string[] = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.name));
  await page.goto("/login");
  await expect(page.getByLabel("Email", { exact: true })).toHaveAttribute(
    "autocomplete",
    "email",
  );
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
    "autocomplete",
    "current-password",
  );
  await page.getByLabel("Email", { exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
  expect(runtimeErrors, "browser runtime errors").toEqual([]);
});

test("REG-12 anonymous no-sites recovery cannot become a protected redirect loop", async ({
  page,
}) => {
  await page.goto("/no-sites");
  await expect(page).toHaveURL(/\/login$/);
  await page.reload();
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
});

test("REG-10 legacy invite without a token provides an honest recovery state", async ({
  page,
}) => {
  await page.goto("/invite");
  await expect(
    page.getByRole("heading", {
      name: "No invitation is saved in this browser",
    }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText(
    "PRIVATE_PROVIDER_DETAIL",
  );
});
