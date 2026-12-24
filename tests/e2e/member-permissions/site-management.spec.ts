import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { signIn } from "./browser-steps.ts";
import { expect, noCustomActionsTest as test } from "./journey-fixtures.ts";
import {
  JOURNEY_FIXTURES, JOURNEY_ORGANIZATIONS, JOURNEY_SITES, LOCAL_API_URL, LOCAL_WEB_URL, type LocalHarness,
} from "./local-harness.ts";

function sitesUrl(organizationId: string) {
  return `${LOCAL_WEB_URL}/dashboard/sites?organization=${organizationId}`;
}

const owner = JOURNEY_FIXTURES.owner;
const foreign = JOURNEY_SITES.foreign;
const input = { name: "Additional site", timezone: "Africa/Casablanca" };

test("Owner adds and edits their sites in place and sees the quota dialog", async ({ page, acceptance }) => {
  // quarantine: #109 existing multi-step journey timeout override
  test.setTimeout(120_000);
  const organizationId = seedOrganization(acceptance.harness);

  await signIn(page, owner);
  await page.goto(`${LOCAL_WEB_URL}/dashboard?organization=${organizationId}`);
  await page.getByRole("link", { name: "Sites", exact: true }).click();
  await expect(page).toHaveURL(sitesUrl(organizationId));
  await expect(page.getByRole("heading", { name: "Sites", exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Sites" }).getByText("Existing site", { exact: true })).toBeVisible();
  await expect(page.getByText(foreign.name, { exact: true })).toHaveCount(0);

  const add = page.getByRole("button", { name: "Add site", exact: true });
  await add.click();
  const create = page.getByRole("dialog", { name: "Add site" });
  await expect(create.getByLabel("Site name")).toBeFocused();
  await expect(create.getByRole("combobox", { name: "Time zone" })).toHaveValue("Africa/Casablanca");
  await create.getByLabel("Site name").fill("Cancelled site");
  await create.getByRole("button", { name: "Cancel" }).click();
  const question = page.getByRole("alertdialog", { name: "Abandonner vos modifications ?" });
  await question.getByRole("button", { name: "Abandonner" }).click();
  await expect(create).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(page.getByText("Cancelled site", { exact: true })).toHaveCount(0);

  await add.click();
  await create.getByLabel("Site name").fill("Second site");
  await create.getByRole("combobox", { name: "Time zone" }).fill("Invalid/TimeZone");
  await expect(page.getByText(/No time zone matches/i).first()).toBeVisible();
  await create.getByRole("combobox", { name: "Time zone" }).press("Escape");
  await expect(create).toBeVisible();
  await expect(create.getByLabel("Site name")).toHaveValue("Second site");
  await create.getByRole("button", { name: "Close dialog" }).click();
  await question.getByRole("button", { name: "Continuer la saisie" }).click();
  await create.getByRole("combobox", { name: "Time zone" }).fill("maroc");
  await page.getByRole("option", { name: /Africa\/Casablanca/ }).click();
  await create.getByRole("button", { name: "Create site" }).click();
  await expect(create).toHaveCount(0);
  await expect(question).toHaveCount(0);
  await expect(page).toHaveURL(sitesUrl(organizationId));
  await expect(page.getByText("Second site", { exact: true })).toBeVisible();
  await expect(add).toBeDisabled();

  await page.getByRole("button", { name: "Site limit information" }).click();
  const quota = page.getByRole("dialog", { name: "Site limit reached" });
  await expect(quota.getByText(/Contactez les administrateurs de la plateforme/)).toBeVisible();
  await quota.getByRole("button", { name: "Close dialog" }).click();

  await page.getByRole("button", { name: "Edit site Second site" }).click();
  const edit = page.getByRole("dialog", { name: "Edit site" });
  await expect(edit.getByLabel("Site name")).toHaveValue("Second site");
  await page.keyboard.press("Escape");
  await expect(edit).toHaveCount(0);
  await page.getByRole("button", { name: "Edit site Second site" }).click();
  await edit.getByLabel("Site name").fill("Discarded name");
  await page.keyboard.press("Escape");
  await question.getByRole("button", { name: "Abandonner" }).click();
  await expect(edit).toHaveCount(0);
  await page.getByRole("button", { name: "Edit site Second site" }).click();
  await expect(edit.getByLabel("Site name")).toHaveValue("Second site");
  await edit.getByLabel("Site name").fill("Renamed site");
  await edit.getByRole("combobox", { name: "Time zone" }).fill("paris");
  await page.getByRole("option", { name: /Europe\/Paris/ }).click();
  await edit.getByRole("button", { name: "Save site" }).click();
  await expect(edit).toHaveCount(0);
  await expect(question).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: "Renamed site" })).toContainText("Europe/Paris");
  await expect(page.getByText("Second site", { exact: true })).toHaveCount(0);
  await expect(add).toBeDisabled();

  await page.goto(sitesUrl(JOURNEY_ORGANIZATIONS.secondary.id));
  await expect(page.getByRole("heading", { name: "Sites are unavailable" })).toBeVisible();
  await expect(page.getByText(foreign.name, { exact: true })).toHaveCount(0);
});

test("Site API enforces owner scope and the quota across concurrent requests", async ({ request, acceptance }) => {
  // quarantine: #109 existing multi-step journey timeout override
  test.setTimeout(120_000);
  const organizationId = seedOrganization(acceptance.harness);

  function headers(identity: Parameters<typeof acceptance.auth.tokenFor>[0], scope = organizationId) {
    return {
      authorization: `Bearer ${acceptance.auth.tokenFor(identity)}`,
      "x-organization-id": scope,
    };
  }
  const own = headers(owner);
  const outside = headers(owner, JOURNEY_ORGANIZATIONS.secondary.id);
  const manager = headers(JOURNEY_FIXTURES.manager, JOURNEY_ORGANIZATIONS.primary.id);
  const custom = headers(JOURNEY_FIXTURES.scopedStaff, JOURNEY_ORGANIZATIONS.primary.id);
  const suspended = headers(JOURNEY_FIXTURES.suspendedOwner, JOURNEY_ORGANIZATIONS.suspended.id);
  const sites = `${LOCAL_API_URL}/sites`;

  await expectStatus(request.get(sites), 401);
  await expectStatus(request.get(sites, { headers: outside }), 403);
  await expectStatus(request.post(sites, { headers: outside, data: input }), 403);
  await expectStatus(request.patch(`${sites}/${foreign.id}`, { headers: own, data: input }), 404);
  await expectStatus(request.get(sites, { headers: custom }), 403);
  await expectStatus(request.get(sites, { headers: manager }), 403);
  await expectStatus(request.post(sites, { headers: manager, data: input }), 403);
  await expectStatus(request.patch(`${sites}/${JOURNEY_SITES.primary.id}`, { headers: manager, data: input }), 403);
  await expectStatus(request.get(sites, { headers: headers(JOURNEY_FIXTURES.platformAdmin) }), 403);
  await expectStatus(request.get(sites, { headers: suspended }), 200);
  const suspension = await request.post(sites, { headers: suspended, data: input });
  expect(suspension.status()).toBe(409);
  expect(await suspension.json()).toMatchObject({ code: "ORGANIZATION_NOT_ACTIVE" });
  await expectStatus(request.post(sites, {
    headers: own,
    data: { ...input, organizationId: foreign.organizationId },
  }), 400);
  await expectStatus(request.post(sites, {
    headers: own,
    data: { name: "Bad zone site", timezone: "Invalid/TimeZone" },
  }), 400);

  const outcomes = await Promise.all([
    request.post(sites, { headers: own, data: input }),
    request.post(sites, { headers: own, data: { ...input, name: "Racing site" } }),
  ]);
  expect(outcomes.map((result) => result.status()).sort()).toEqual([201, 409]);
  expect(await outcomes.find((result) => result.status() === 409)?.json()).toMatchObject({ code: "SITE_LIMIT_REACHED" });
  const full = await request.get(sites, { headers: own });
  expect(full.status()).toBe(200);
  expect(await full.json()).toMatchObject({ siteLimit: 2, items: [expect.any(Object), expect.any(Object)] });

  const admin = `${LOCAL_API_URL}/v1/admin/organizations/${organizationId}/sites`;
  await expectStatus(request.post(admin, { headers: own, data: input }), 403);
  await expectStatus(request.post(admin, {
    headers: headers(JOURNEY_FIXTURES.platformAdmin),
    data: { ...input, name: "Admin-approved third site" },
  }), 201);
  const expanded = await request.get(sites, { headers: own });
  expect(expanded.status()).toBe(200);
  const expandedList = await expanded.json();
  expect(expandedList.siteLimit).toBe(2);
  expect(expandedList.items).toHaveLength(3);
  expect(expandedList.items).toContainEqual(expect.objectContaining({ name: "Admin-approved third site" }));
  await expectStatus(request.post(sites, { headers: own, data: input }), 409);
});

function seedOrganization(harness: LocalHarness) {
  const organizationId = randomUUID();
  harness.adminSql(`
    INSERT INTO app.organizations(id, name, slug, status)
      VALUES ('${organizationId}', 'Sites test gym', 'sites-${organizationId}', 'active');
    INSERT INTO app.staff_memberships(organization_id, auth_user_id, role)
      VALUES ('${organizationId}', '${owner.userId}', 'owner');
    INSERT INTO app.sites(organization_id, name) VALUES ('${organizationId}', 'Existing site');
  `);
  return organizationId;
}

async function expectStatus(response: ReturnType<APIRequestContext["get"]>, status: number) {
  expect((await response).status()).toBe(status);
}
