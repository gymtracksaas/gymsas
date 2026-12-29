import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";

import { noCustomActionsTest as test, expect } from "./journey-fixtures.ts";
import { signIn, choosePayment, membershipMemberPicker } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from "./local-harness.ts";

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(240_000);

const owner = JOURNEY_FIXTURES.owner;
const primary = JOURNEY_SITES.primary;
const secondary = JOURNEY_SITES.secondary;
const memberSearchRoute = "**/dashboard/memberships/member-search";

function creationUrl(): string {
  return `${LOCAL_WEB_URL}/dashboard/memberships/new?organization=${encodeURIComponent(owner.organizationId)}`;
}

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

async function fillMembership(page: Page, planLabel: string) {
  await page.getByLabel("Formule", { exact: true }).selectOption({ label: planLabel });
  await page.getByLabel("Date de début", { exact: true }).fill(today());
  await choosePayment(page, "Non payé");
}

async function submittedMemberId(page: Page): Promise<string> {
  return page.evaluate(() => {
    const form = [...document.querySelectorAll("form")].find((candidate) =>
      candidate.querySelector("[data-testid='membership-preview']") !== null,
    );
    const value = form ? new FormData(form).get("memberId") : null;
    return typeof value === "string" ? value : "";
  });
}

function memberOption(page: Page, label: string) {
  return page.getByRole("listbox", { name: "Membre actif" }).getByRole("option", { name: label, exact: false });
}

async function loadMore(page: Page, expected: number) {
  await page.getByRole("button", { name: "Afficher plus de membres", exact: true }).click();
  await expect
    .poll(
      () => page.getByRole("listbox", { name: "Membre actif" }).getByRole("option").count(),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(expected);
}

test("pagination loads later pages, resets on a new query and still reaches the 101st member", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const planId = randomUUID();
  const planName = `Picker Plan ${stamp}`;
  const members = Array.from({ length: 101 }, (_, index) => ({
    id: randomUUID(),
    firstName: `Bulk${stamp}${String(index + 1).padStart(3, "0")}`,
  }));
  const target = members[100]!;
  const otherId = randomUUID();

  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, currency, is_active)
      VALUES ('${planId}', '${owner.organizationId}', '${planName}', 1, 120.00, 'MAD', true);
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES
      ${members
        .map(
          (member) =>
            `('${member.id}', '${owner.organizationId}', '${primary.id}', '${member.firstName}', 'Picker', 'active')`,
        )
        .join(",\n")},
      ('${otherId}', '${owner.organizationId}', '${primary.id}', 'Other${stamp}', 'Solo', 'active');
  `);

  try {
    await signIn(page, owner);
    await page.goto(creationUrl());
    await page.getByRole("combobox", { name: "Site", exact: true }).selectOption({ label: primary.name });
    const picker = membershipMemberPicker(page);
    const listbox = page.getByRole("listbox", { name: "Membre actif" });

    await picker.fill(`Bulk${stamp}`);
    await expect(listbox.getByRole("option"), "the first page contains ten rows").toHaveCount(10);
    await loadMore(page, 10);
    await loadMore(page, 20);
    expect(
      await listbox.getByRole("option").count(),
      "three pages are loaded",
    ).toBeGreaterThanOrEqual(30);
    const labels = await listbox.getByRole("option").allTextContents();
    expect(new Set(labels).size, "paged options are unique").toBe(labels.length);

    await picker.fill(`Other${stamp}`);
    await expect(listbox.getByRole("option"), "a new query resets pagination").toHaveCount(1);
    await expect(memberOption(page, `Bulk${stamp}`), "stale options are replaced").toHaveCount(0);

    await picker.fill(target.firstName);
    await memberOption(page, `${target.firstName} Picker`).click();
    await expect.poll(() => submittedMemberId(page)).toBe(target.id);
    await fillMembership(page, `${planName} · 120,00 MAD`);
    await page.getByRole("button", { name: "Enregistrer non payé · 120,00 MAD", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/, { timeout: 30_000 });
    expect(
      acceptance.harness.queryRows(
        `SELECT customer_id::text AS customer_id FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id = '${target.id}'`,
      ),
    ).toHaveLength(1);
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.membership_periods WHERE organization_id = '${owner.organizationId}' AND customer_id IN (${[...members.map((member) => `'${member.id}'`), `'${otherId}'`].join(",")});
      DELETE FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id IN (${[...members.map((member) => `'${member.id}'`), `'${otherId}'`].join(",")});
      DELETE FROM app.customers WHERE organization_id = '${owner.organizationId}' AND id IN (${[...members.map((member) => `'${member.id}'`), `'${otherId}'`].join(",")});
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

test("duplicate names stay distinguishable across pages and a site change clears the selection", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const planId = randomUUID();
  const planName = `Scope Plan ${stamp}`;
  const twins = Array.from({ length: 12 }, () => randomUUID());
  const secondaryTwin = randomUUID();
  const label = `Twin${stamp} Name`;

  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, currency, is_active)
      VALUES ('${planId}', '${owner.organizationId}', '${planName}', 1, 90.00, 'MAD', true);
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES
      ${twins
        .map(
          (id) =>
            `('${id}', '${owner.organizationId}', '${primary.id}', 'Twin${stamp}', 'Name', 'active')`,
        )
        .join(",\n")},
      ('${secondaryTwin}', '${owner.organizationId}', '${secondary.id}', 'Twin${stamp}', 'Name', 'active');
  `);

  try {
    await signIn(page, owner);
    await page.goto(creationUrl());
    const site = page.getByRole("combobox", { name: "Site", exact: true });
    await site.selectOption({ label: primary.name });
    const picker = membershipMemberPicker(page);
    const listbox = page.getByRole("listbox", { name: "Membre actif" });

    await picker.fill(`Twin${stamp}`);
    await expect(listbox.getByRole("option")).toHaveCount(10);
    await loadMore(page, 10);
    const options = listbox.getByRole("option");
    await expect(options, "the second page exposes both duplicates").toHaveCount(12);
    const texts = await options.allTextContents();
    expect(new Set(texts).size, "each duplicate carries a stable reference").toBe(12);
    const selectedText = texts[11]!;
    const reference = selectedText.match(/#([0-9a-f]{8})/)?.[1];
    expect(reference, "the option shows a short stable reference").toMatch(/^[0-9a-f]{8}$/);
    await options.nth(11).click();
    const selectedId = await submittedMemberId(page);
    expect(selectedId.startsWith(reference!), "the submitted id matches the visible reference").toBe(true);

    await site.selectOption({ label: secondary.name });
    await expect.poll(() => submittedMemberId(page), "a scope change clears the old member id").toBe("");
    expect(await picker.inputValue(), "a scope change clears the old label").toBe("");
    await fillMembership(page, `${planName} · 90,00 MAD`);
    const submit = page.getByRole("button", { name: "Enregistrer non payé · 90,00 MAD", exact: true });
    await submit.click();
    await expect(page, "submission is blocked until a member is selected").toHaveURL(/\/dashboard\/memberships\/new/);
    expect(
      acceptance.harness.queryRows(
        `SELECT id FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id IN (${[...twins.map((id) => `'${id}'`), `'${secondaryTwin}'`].join(",")})`,
      ),
    ).toHaveLength(0);

    await picker.fill(`Twin${stamp}`);
    await expect(listbox.getByRole("option"), "the other site exposes exactly its own member").toHaveCount(1);
    await memberOption(page, label).click();
    expect(await submittedMemberId(page)).toBe(secondaryTwin);
    await submit.click();
    await expect(page).toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/, { timeout: 30_000 });
    expect(
      acceptance.harness.queryRows(
        `SELECT customer_id::text AS customer_id, site_id::text AS site_id FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id = '${secondaryTwin}'`,
      ),
    ).toEqual([{ customer_id: secondaryTwin, site_id: secondary.id }]);
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.membership_periods WHERE organization_id = '${owner.organizationId}' AND customer_id IN (${[...twins.map((id) => `'${id}'`), `'${secondaryTwin}'`].join(",")});
      DELETE FROM app.memberships WHERE organization_id = '${owner.organizationId}' AND customer_id IN (${[...twins.map((id) => `'${id}'`), `'${secondaryTwin}'`].join(",")});
      DELETE FROM app.customers WHERE id IN (${[...twins.map((id) => `'${id}'`), `'${secondaryTwin}'`].join(",")});
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

test("a full name finds the member, rapid typing and delayed responses stay scoped, and retry is keyboard reachable", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const memberId = randomUUID();
  const planId = randomUUID();
  const firstName = `Keyboard${stamp}`;

  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, currency, is_active)
      VALUES ('${planId}', '${owner.organizationId}', 'Keyboard Plan ${stamp}', 1, 80, 'MAD', true);
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
      VALUES ('${memberId}', '${owner.organizationId}', '${primary.id}', '${firstName}', 'Picker', 'active');
  `);

  try {
    await signIn(page, owner);
    await page.goto(creationUrl());
    await page.getByRole("combobox", { name: "Site", exact: true }).selectOption({ label: primary.name });
    const picker = membershipMemberPicker(page);
    const listbox = page.locator('[data-gymtrack-member-picker] [data-slot="combobox-list"]');

    await test.step("a full name in reverse order finds the member", async () => {
      await picker.fill(`Picker ${firstName}`);
      await expect(listbox.getByRole("option")).toHaveCount(1);
      await expect(memberOption(page, `${firstName} Picker`)).toBeVisible();
    });

    await test.step("rapid typing and a delayed stale response keep the newest query", async () => {
      let held: import("@playwright/test").Route | undefined;
      await page.route(memberSearchRoute, async (route) => {
        if (route.request().method() === "POST" && route.request().postDataJSON()?.query === `Delay${stamp}`) {
          held = route;
          return;
        }
        await route.continue();
      });
      try {
        await picker.fill("");
        await picker.pressSequentially(`Delay${stamp}`, { delay: 20 });
        await expect.poll(() => Boolean(held), { timeout: 10_000 }).toBe(true);
        const delayedRequest = held?.request();
        const canceled = page.waitForEvent("requestfailed", {
          predicate: (request) => request === delayedRequest,
        });
        await picker.fill(firstName);
        await expect(memberOption(page, `${firstName} Picker`)).toBeVisible();
        await held?.continue().catch(() => undefined);
        held = undefined;
        await canceled;
        await expect(memberOption(page, `Delay${stamp}`)).toHaveCount(0);
      } finally {
        await held?.continue().catch(() => undefined);
        await page.unroute(memberSearchRoute);
      }
    });

    await test.step("retry is reachable and activatable from the keyboard", async () => {
      let failNext = true;
      await page.route(memberSearchRoute, async (route) => {
        if (route.request().method() === "POST" && failNext) {
          failNext = false;
          await route.abort();
          return;
        }
        await route.continue();
      });
      try {
        await picker.fill(firstName.slice(0, 6));
        const alert = page.getByRole("alert").filter({ hasText: "La recherche de membres est indisponible." });
        await expect(alert).toBeVisible();
        const retry = alert.getByRole("button", { name: "Réessayer", exact: true });
        await picker.press("Shift+Tab");
        await expect(retry).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(memberOption(page, `${firstName} Picker`)).toBeVisible();
      } finally {
        await page.unroute(memberSearchRoute);
      }
    });

    await test.step("keyboard selection and Escape keep focus in the input", async () => {
      await picker.fill(firstName);
      await expect(memberOption(page, `${firstName} Picker`)).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(picker).toHaveValue(`${firstName} Picker`);
      await page.getByRole("button", { name: "Afficher les membres", exact: true }).click();
      await expect(listbox).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(listbox).toBeHidden();
      await expect(picker).toBeFocused();

      await picker.fill(`${firstName} Different`);
      await picker.press("Tab");
      await expect(picker).toHaveValue(`${firstName} Picker`);
      await expect.poll(() => submittedMemberId(page)).toBe(memberId);
    });

    await test.step("the intercepted dialog keeps the popup inside the viewport", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships?organization=${encodeURIComponent(owner.organizationId)}`);
      await page.getByRole("link", { name: "Créer un abonnement", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Créer un abonnement" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("combobox", { name: "Site", exact: true }).selectOption({ label: primary.name });
      await dialog.getByRole("combobox", { name: "Membre actif", exact: true }).click();
      const popup = page.locator("[data-gymtrack-member-picker]:visible");
      await expect(popup.getByRole("option").first()).toBeVisible();
      const box = await popup.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      expect(box!.y + box!.height).toBeLessThanOrEqual(844);
      await popup.getByRole("option", { name: `${firstName} Picker`, exact: false }).click();
      await expect.poll(() => submittedMemberId(page)).toBe(memberId);
    });
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

test("memberQ deep links survive plan filtering, refresh and back navigation", async ({ page, acceptance }) => {
  const stamp = randomUUID().slice(0, 8);
  const memberId = randomUUID();
  const planId = randomUUID();
  const firstName = `Deep${stamp}`;

  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, currency, is_active)
      VALUES ('${planId}', '${owner.organizationId}', 'Deep Plan ${stamp}', 1, 60, 'MAD', true);
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
      VALUES ('${memberId}', '${owner.organizationId}', '${primary.id}', '${firstName}', 'Link', 'active');
  `);

  try {
    await signIn(page, owner);
    const url = `${creationUrl()}&siteId=${primary.id}&memberQ=${encodeURIComponent(firstName)}`;
    await page.goto(url);
    const picker = membershipMemberPicker(page);
    await expect(picker, "the deep-link query seeds the picker").toHaveValue(firstName);

    await page.getByLabel("Rechercher une formule", { exact: true }).fill("Deep");
    const matchesFilteredCreation = (target: URL) =>
      target.pathname === "/dashboard/memberships/new" &&
      target.searchParams.get("planQ") === "Deep" &&
      target.searchParams.get("memberQ") === firstName;
    await expect(page).toHaveURL(matchesFilteredCreation);
    await expect(page.getByLabel("Formule", { exact: true }).locator("option"))
      .toHaveText(["Choisir une formule", `Deep Plan ${stamp} · 60,00 MAD`]);
    await page.reload();
    await expect(picker).toHaveValue(firstName);
    await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships?organization=${owner.organizationId}`);
    await page.goBack();
    await expect(page).toHaveURL(matchesFilteredCreation);
    await expect(picker).toHaveValue(firstName);
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});

test("revoking the manager's site access makes the next search fail closed", async ({ page, acceptance }) => {
  const manager = JOURNEY_FIXTURES.manager;
  const memberId = randomUUID();
  const planId = randomUUID();
  const firstName = `Revoked${randomUUID().slice(0, 8)}`;

  acceptance.harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, currency, is_active)
      VALUES ('${planId}', '${manager.organizationId}', 'Revoked Plan', 1, 70, 'MAD', true);
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
      VALUES ('${memberId}', '${manager.organizationId}', '${primary.id}', '${firstName}', 'Member', 'active');
  `);

  try {
    await signIn(page, manager);
    await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/new?organization=${encodeURIComponent(manager.organizationId)}`);
    await page.getByRole("combobox", { name: "Site", exact: true }).selectOption({ label: primary.name });
    const picker = membershipMemberPicker(page);
    await picker.fill(firstName);
    await expect(page.getByRole("option", { name: `${firstName} Member`, exact: false })).toBeVisible();

    acceptance.harness.adminSql(`
      DELETE FROM app.site_assignments WHERE staff_membership_id = '${manager.staffMembershipId}' AND site_id = '${primary.id}';
    `);
    await picker.fill(`${firstName.slice(0, 5)}M`);
    await expect(page.getByRole("alert").filter({ hasText: "La recherche de membres est indisponible." })).toBeVisible();
    await expect(page.getByRole("option", { name: `${firstName} Member`, exact: false })).toHaveCount(0);
  } finally {
    acceptance.harness.adminSql(`
      INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
        VALUES ('00000000-0000-4000-8000-000000000521', '${manager.organizationId}', '${manager.staffMembershipId}', '${primary.id}')
        ON CONFLICT (id) DO NOTHING;
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id = '${planId}';
    `);
  }
});
