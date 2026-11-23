import { signIn } from "./browser-steps.ts";
import { expect, test } from "./journey-fixtures.ts";
import { JOURNEY_FIXTURES } from "./local-harness.ts";

test("Admin filters the full directory and keeps filters when paging", async ({ page, acceptance }) => {
  acceptance.harness.adminSql(`
    INSERT INTO app.organizations (name, slug, status)
    SELECT 'ZZ Directory journey ' || lpad(n::text, 3, '0'),
      'admin-directory-journey-' || n,
      CASE WHEN n = 22 THEN 'active' ELSE 'suspended' END
    FROM generate_series(1, 22) n
  `);

  try {
    await signIn(page, JOURNEY_FIXTURES.platformAdmin);
    await page.goto("/admin/organizations");

    const search = page.getByRole("searchbox", { name: "Search organizations" });
    const status = page.getByLabel("Lifecycle status");
    const apply = page.getByRole("button", { name: "Apply filters" });
    const first = page.getByRole("link", { name: "ZZ Directory journey 001", exact: true });
    const lastSuspended = page.getByRole("link", { name: "ZZ Directory journey 021", exact: true });
    const active = page.getByRole("link", { name: "ZZ Directory journey 022", exact: true });

    await expect(first).toBeVisible();
    await expect(active).toHaveCount(0);
    await search.fill("zz directory journey");
    await status.selectOption("suspended");
    await apply.click();
    await expect(page).toHaveURL((url) => url.searchParams.get("status") === "suspended");
    await expect(first).toBeVisible();

    await page.getByRole("link", { name: "Next page" }).click();
    await expect(page).toHaveURL((url) =>
      url.searchParams.get("query") === "zz directory journey" &&
      url.searchParams.get("status") === "suspended" &&
      url.searchParams.get("page") === "2",
    );
    await expect(lastSuspended).toBeVisible();
    await expect(active).toHaveCount(0);

    await search.fill("admin-directory-journey-22");
    await status.selectOption("active");
    await apply.click();
    await expect(page).toHaveURL((url) =>
      !url.searchParams.has("page") && url.searchParams.get("status") === "active",
    );
    await expect(active).toBeVisible();
    await expect(lastSuspended).toHaveCount(0);
  } finally {
    acceptance.harness.adminSql("DELETE FROM app.organizations WHERE slug LIKE 'admin-directory-journey-%'");
  }
});
