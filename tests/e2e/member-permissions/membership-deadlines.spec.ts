import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect, test } from "./journey-fixtures.ts";
import { signIn } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, JOURNEY_ORGANIZATIONS, JOURNEY_SITES, LOCAL_API_URL } from "./local-harness.ts";

test.use({ activatedActions: [] });
test.setTimeout(120_000);

test("Owner views local membership deadlines, exports all matching rows and sees actual payment states", async ({ page, request, acceptance }) => {
  const organizationId = randomUUID();
  const siteId = randomUUID();
  const otherSiteId = randomUUID();
  const planId = randomUUID();
  const owner = JOURNEY_FIXTURES.owner;
  const harness = acceptance.harness;
  harness.adminSql(`
    INSERT INTO app.organizations(id,name,slug,status)
      VALUES ('${organizationId}','Deadline gym','deadline-${organizationId}','active');
    INSERT INTO app.staff_memberships(organization_id,auth_user_id,role)
      VALUES ('${organizationId}','${owner.userId}','owner');
    INSERT INTO app.sites(id,organization_id,name,timezone) VALUES
      ('${siteId}','${organizationId}','Deadline East','Pacific/Kiritimati'),
      ('${otherSiteId}','${organizationId}','Deadline West','Etc/GMT+11');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
      VALUES ('${planId}','${organizationId}','Deadline plan',1,300);

    WITH definitions(first_name, offset_days, status, site_id) AS (
      SELECT 'Today ' || item, 0, 'active', '${siteId}'::uuid FROM generate_series(1, 26) AS item
      UNION ALL VALUES ('=1+2', 0, 'active', '${siteId}'::uuid),
        ('Today elsewhere', 0, 'active', '${otherSiteId}'::uuid),
        ('Tomorrow', 1, 'active', '${siteId}'::uuid),
        ('Day seven', 7, 'active', '${siteId}'::uuid),
        ('Day eight', 8, 'active', '${siteId}'::uuid),
        ('Suspended member', 0, 'suspended', '${siteId}'::uuid),
        ('Cancelled member', 0, 'cancelled', '${siteId}'::uuid),
        ('Paid fixture', -40, 'active', '${siteId}'::uuid),
        ('Overdue fixture', -40, 'active', '${siteId}'::uuid),
        ('Due today fixture', 40, 'active', '${siteId}'::uuid)
    ), added AS (
      INSERT INTO app.customers(organization_id,site_id,first_name,last_name)
      SELECT '${organizationId}',site_id,first_name,chr(201) || 'quipe' FROM definitions
      RETURNING id,site_id,first_name
    )
    INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status)
      SELECT '${organizationId}',a.site_id,a.id,'${planId}',
        CASE d.offset_days
          WHEN -40 THEN date '2020-01-01'
          WHEN 40 THEN (now() AT TIME ZONE s.timezone)::date
          ELSE (now() AT TIME ZONE s.timezone)::date - 5 END,
        (now() AT TIME ZONE s.timezone)::date + d.offset_days,d.status
      FROM added a JOIN definitions d ON d.first_name=a.first_name
        JOIN app.sites s ON s.id=a.site_id;

    INSERT INTO app.membership_periods(organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      SELECT m.organization_id,m.site_id,m.customer_id,m.id,m.start_date,
        (m.start_date + interval '1 month')::date,m.start_date,30000
      FROM app.memberships m JOIN app.customers c ON c.id=m.customer_id
      WHERE m.organization_id='${organizationId}' AND c.first_name IN ('Paid fixture','Overdue fixture','Due today fixture');

    INSERT INTO app.payments(organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
      SELECT p.organization_id,p.id,30000,now(),'${owner.userId}',p.site_id
      FROM app.membership_periods p JOIN app.customers c ON c.id=p.customer_id
      WHERE p.organization_id='${organizationId}' AND c.first_name='Paid fixture';
    INSERT INTO app.period_settlements(organization_id,membership_period_id,payment_id)
      SELECT organization_id,membership_period_id,id FROM app.payments WHERE organization_id='${organizationId}';
  `);

  try {
    await signIn(page, owner);
    await page.goto(`/dashboard?organization=${organizationId}`);
    await page.getByRole("link", { name: "\u00c9ch\u00e9ances", exact: true }).click();
    await expect(page.getByRole("heading", { name: "\u00c9ch\u00e9ances" })).toBeVisible();
    const view = page.getByRole("combobox", { name: "Afficher", exact: true });
    const site = page.getByRole("combobox", { name: "Site", exact: true });
    await expect(view).toHaveValue("today");
    await site.selectOption(siteId);
    await expect(page).toHaveURL(({ searchParams }) => searchParams.get("siteId") === siteId);
    const table = page.getByRole("table");
    await expect(table.getByRole("row")).toHaveCount(26);
    await expect(table.getByText("Today elsewhere", { exact: false })).toHaveCount(0);
    await expect(table.getByText("\u00c0 v\u00e9rifier").first()).toBeVisible();
    await page.getByRole("link", { name: "Page suivante" }).click();
    await expect(table.getByRole("row")).toHaveCount(3);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Exporter en CSV" }).click(),
    ]);
    const path = await download.path();
    expect(path).toBeTruthy();
    const content = await readFile(path!, "utf8");
    expect(download.suggestedFilename()).toBe("gymtrack-echeances.csv");
    expect(content).toMatch(/^\uFEFF"Nom complet";"Matricule";"Site";"Formule";/);
    expect(content.trimEnd().split("\r\n")).toHaveLength(28);
    expect(content).toMatch(/"'=1\+2 \u00c9quipe";"GT-\d{6,}"/);
    expect(content).not.toContain("Today elsewhere");

    await view.selectOption("upcoming");
    await expect(table.getByRole("row")).toHaveCount(3);
    await expect(table.getByText(/Tomorrow/)).toBeVisible();
    await expect(table.getByText(/Day seven/)).toBeVisible();
    await expect(table.getByText(/Day eight/)).toHaveCount(0);

    await view.selectOption("overdue");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table.getByText(/Overdue fixture/)).toBeVisible();
    await expect(table.getByText(/Paid fixture|Due today fixture/)).toHaveCount(0);
    await expect(table.getByText("En retard", { exact: true })).toBeVisible();

    const headers = { authorization: `Bearer ${acceptance.auth.tokenFor(owner)}`, "x-organization-id": organizationId };
    const api = `${LOCAL_API_URL}/membership-deadlines`;
    const westResult = await request.get(`${api}?siteId=${otherSiteId}`, { headers });
    expect(westResult.status()).toBe(200);
    const westLocalDate = harness.queryRows(`SELECT (now() AT TIME ZONE 'Etc/GMT+11')::date::text AS day`)[0]?.day;
    expect(await westResult.json()).toMatchObject({ items: [expect.objectContaining({ date: westLocalDate })] });
    expect((await request.get(`${api}?siteId=${JOURNEY_SITES.foreign.id}`, { headers })).status()).toBe(403);
    expect((await request.get(`${api}/export`, { headers: { ...headers, "x-organization-id": JOURNEY_ORGANIZATIONS.secondary.id } })).status()).toBe(403);
    const foreignExport = await page.request.get(`/dashboard/deadlines/export?organization=${organizationId}&siteId=${JOURNEY_SITES.foreign.id}`);
    expect(foreignExport.status()).toBe(403);
    const manager = JOURNEY_FIXTURES.manager;
    const managerExport = await request.get(`${api}/export`, {
      headers: { authorization: `Bearer ${acceptance.auth.tokenFor(manager)}`, "x-organization-id": manager.organizationId },
    });
    expect(managerExport.status()).toBe(403);

    const creations = await Promise.all(["Concurrent one", "Concurrent two"].map(firstName =>
      request.post(`${LOCAL_API_URL}/members`, { headers, data: { siteId, firstName, lastName: "Deadline" } })));
    expect(creations.map(result => result.status())).toEqual([201, 201]);
    const numbers = harness.queryRows(`SELECT id,member_number::text AS number FROM app.customers WHERE organization_id='${organizationId}' AND first_name LIKE 'Concurrent %'`);
    expect(new Set(numbers.map(row => row.number)).size).toBe(2);
    harness.adminSql(`UPDATE app.customers SET first_name='Renamed',site_id='${otherSiteId}' WHERE id='${numbers[0]?.id}'`);
    const after = harness.queryRows(`SELECT member_number::text AS number FROM app.customers WHERE id='${numbers[0]?.id}'`);
    expect(after[0]?.number).toBe(numbers[0]?.number);
  } finally {
    harness.adminSql(`UPDATE app.staff_memberships SET revoked_at=now() WHERE organization_id='${organizationId}'`);
  }
});
