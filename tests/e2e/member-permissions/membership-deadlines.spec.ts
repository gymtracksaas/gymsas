import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect, noCustomActionsTest as test } from "./journey-fixtures.ts";
import { signIn } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, JOURNEY_ORGANIZATIONS, JOURNEY_SITES, LOCAL_API_URL } from "./local-harness.ts";

test.setTimeout(120_000);

test("Owner views local membership deadlines, exports all matching rows and sees actual payment states", async ({ page, request, acceptance }) => {
  const organizationId = randomUUID();
  const siteId = randomUUID();
  const otherSiteId = randomUUID();
  const planId = randomUUID();
  const exemptPlanId = randomUUID();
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
      VALUES ('${planId}','${organizationId}','Deadline plan',1,300),
        ('${exemptPlanId}','${organizationId}','Exempt deadline plan',1,0);

    WITH definitions(first_name, offset_days, status, site_id) AS (
      SELECT 'Today ' || item, 0, 'active', '${siteId}'::uuid FROM generate_series(1, 26) AS item
      UNION ALL
      SELECT name, bounds.offset_days, 'active', '${siteId}'::uuid
      FROM (VALUES ('Upcoming paid'), ('Upcoming exempt')) AS examples(name)
      CROSS JOIN LATERAL (
        SELECT days AS offset_days FROM generate_series(2, 6) AS days
        WHERE extract(day FROM (now() AT TIME ZONE 'Pacific/Kiritimati')::date + days + 1) <= 28
        ORDER BY days LIMIT 1
      ) AS bounds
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
      SELECT '${organizationId}',a.site_id,a.id,
        CASE WHEN a.first_name='Upcoming exempt' THEN '${exemptPlanId}'::uuid ELSE '${planId}'::uuid END,
        CASE d.offset_days
          WHEN -40 THEN date '2020-01-01'
          WHEN 40 THEN (now() AT TIME ZONE s.timezone)::date
          ELSE CASE WHEN a.first_name IN ('Upcoming paid','Upcoming exempt')
            THEN (((now() AT TIME ZONE s.timezone)::date + d.offset_days + 1) - interval '1 month')::date
            ELSE (now() AT TIME ZONE s.timezone)::date - 5 END
        END,
        (now() AT TIME ZONE s.timezone)::date + d.offset_days,d.status
      FROM added a JOIN definitions d ON d.first_name=a.first_name
        JOIN app.sites s ON s.id=a.site_id;

    INSERT INTO app.membership_periods(organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor)
      SELECT m.organization_id,m.site_id,m.customer_id,m.id,m.start_date,
        (m.start_date + interval '1 month')::date,m.start_date,30000
      FROM app.memberships m JOIN app.customers c ON c.id=m.customer_id
      WHERE m.organization_id='${organizationId}' AND c.first_name IN ('Paid fixture','Overdue fixture','Due today fixture');

    INSERT INTO app.membership_periods(organization_id,site_id,customer_id,membership_id,starts_on,ends_on_exclusive,due_date,price_minor,status,exempt_reason)
      SELECT m.organization_id,m.site_id,m.customer_id,m.id,m.start_date,(m.start_date + interval '1 month')::date,m.start_date,m.price_minor,
        CASE WHEN m.price_minor=0 THEN 'exempt' ELSE 'expected' END,
        CASE WHEN m.price_minor=0 THEN 'Fixture' END
      FROM app.memberships m JOIN app.customers c ON c.id=m.customer_id
      WHERE m.organization_id='${organizationId}' AND c.first_name IN ('Upcoming paid','Upcoming exempt');

    INSERT INTO app.payments(organization_id,membership_period_id,amount_minor,received_at,recorded_by_auth_user_id,collected_site_id)
      SELECT p.organization_id,p.id,30000,now(),'${owner.userId}',p.site_id
      FROM app.membership_periods p JOIN app.customers c ON c.id=p.customer_id
      WHERE p.organization_id='${organizationId}' AND c.first_name IN ('Paid fixture','Upcoming paid');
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
      page.getByRole("button", { name: "Exporter en CSV" }).click(),
    ]);
    const path = await download.path();
    expect(path).toBeTruthy();
    const content = await readFile(path!, "utf8");
    expect(download.suggestedFilename()).toBe("gymtrack-echeances.csv");
    expect(content).toMatch(/^\uFEFF"Nom complet";"Matricule";"Site";"Formule";/);
    expect(content.trimEnd().split("\r\n")).toHaveLength(28);
    expect(content).toMatch(/"'=1\+2 \u00c9quipe";"GT-\d{6,}"/);
    expect(content).not.toContain("Today elsewhere");

    const exportPath = "**/dashboard/deadlines/export?**";
    await page.route(exportPath, route => route.fulfill({ status: 503 }));
    await page.getByRole("button", { name: "Exporter en CSV" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "L’export des échéances est indisponible." })).toBeVisible();
    await expect(table.getByRole("row")).toHaveCount(3);
    await page.unroute(exportPath);

    await view.selectOption("upcoming");
    await expect(table.getByRole("row")).toHaveCount(5);
    await expect(table.getByText(/Tomorrow/)).toBeVisible();
    await expect(table.getByText(/Day seven/)).toBeVisible();
    await expect(table.getByRole("row").filter({ hasText: "Upcoming paid" }).getByText("Payé", { exact: true })).toBeVisible();
    await expect(table.getByRole("row").filter({ hasText: "Upcoming exempt" }).getByText("Exonéré", { exact: true })).toBeVisible();
    await expect(table.getByText(/Day eight/)).toHaveCount(0);

    await view.selectOption("overdue");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(table.getByText(/Overdue fixture/)).toBeVisible();
    await expect(table.getByText(/Paid fixture|Due today fixture/)).toHaveCount(0);
    await expect(table.getByText("En retard", { exact: true })).toBeVisible();

    const headers = { authorization: `Bearer ${acceptance.auth.tokenFor(owner)}`, "x-organization-id": organizationId };
    const api = `${LOCAL_API_URL}/membership-deadlines`;
    for (const query of ["view=invalid", "siteId=invalid", "unknown=1", "view=today&view=overdue"]) {
      expect((await request.get(api + "?" + query, { headers })).status()).toBe(400);
      expect((await request.get(api + "/export?" + query, { headers })).status()).toBe(400);
    }
    expect((await request.get(api)).status()).toBe(401);
    expect((await request.get(api + "/export")).status()).toBe(401);
    const westResult = await request.get(`${api}?siteId=${otherSiteId}`, { headers });
    expect(westResult.status()).toBe(200);
    const westLocalDate = harness.queryRows(`SELECT (now() AT TIME ZONE 'Etc/GMT+11')::date::text AS day`)[0]?.day;
    expect(await westResult.json()).toMatchObject({ items: [expect.objectContaining({ date: westLocalDate })] });
    expect((await request.get(`${api}?siteId=${JOURNEY_SITES.foreign.id}`, { headers })).status()).toBe(403);
    expect((await request.get(`${api}/export`, { headers: { ...headers, "x-organization-id": JOURNEY_ORGANIZATIONS.secondary.id } })).status()).toBe(403);
    const foreignExport = await page.request.get(`/dashboard/deadlines/export?organization=${organizationId}&siteId=${JOURNEY_SITES.foreign.id}`);
    expect(foreignExport.status()).toBe(403);
    const suspendedOwner = JOURNEY_FIXTURES.suspendedOwner;
    const suspendedHeaders = {
      authorization: `Bearer ${acceptance.auth.tokenFor(suspendedOwner)}`,
      "x-organization-id": suspendedOwner.organizationId,
    };
    expect((await request.get(api, { headers: suspendedHeaders })).status()).toBe(200);
    expect((await request.get(api + "/export", { headers: suspendedHeaders })).status()).toBe(200);
    const manager = JOURNEY_FIXTURES.manager;
    const managerExport = await request.get(`${api}/export`, {
      headers: { authorization: `Bearer ${acceptance.auth.tokenFor(manager)}`, "x-organization-id": manager.organizationId },
    });
    expect(managerExport.status()).toBe(403);

    const scopedStaff = JOURNEY_FIXTURES.scopedStaff;
    const staffHeaders = {
      authorization: `Bearer ${acceptance.auth.tokenFor(scopedStaff)}`,
      "x-organization-id": scopedStaff.organizationId,
    };
    expect((await request.get(api, { headers: staffHeaders })).status()).toBe(403);
    expect((await request.get(api + "/export", { headers: staffHeaders })).status()).toBe(403);

    harness.adminSql(`
      INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status)
        SELECT m.organization_id,m.site_id,m.customer_id,m.membership_plan_id,m.start_date,m.end_date,'active'
        FROM app.memberships m JOIN app.customers c ON c.id=m.customer_id
        WHERE m.organization_id='${organizationId}' AND c.first_name='Today 1';
    `);
    const repeatedMember = await request.get(`${api}?siteId=${siteId}&limit=100`, { headers });
    expect(repeatedMember.status()).toBe(200);
    const rows = (await repeatedMember.json()).items as Array<{ name: string; membershipId: string; memberNumber: string }>;
    const matching = rows.filter(item => item.name === "Today 1 Équipe");
    expect(matching).toHaveLength(2);
    expect(new Set(matching.map(item => item.membershipId)).size).toBe(2);
    expect(new Set(matching.map(item => item.memberNumber)).size).toBe(1);

    const creations = await Promise.all(["Concurrent one", "Concurrent two"].map(firstName =>
      request.post(`${LOCAL_API_URL}/members`, { headers, data: { siteId, firstName, lastName: "Deadline" } })));
    expect(creations.map(result => result.status())).toEqual([201, 201]);
    const numbers = harness.queryRows(`SELECT id,member_number::text AS number FROM app.customers WHERE organization_id='${organizationId}' AND first_name LIKE 'Concurrent %'`);
    expect(new Set(numbers.map(row => row.number)).size).toBe(2);
    harness.adminSql(`UPDATE app.customers SET first_name='Renamed',site_id='${otherSiteId}' WHERE id='${numbers[0]?.id}'`);
    const after = harness.queryRows(`SELECT member_number::text AS number FROM app.customers WHERE id='${numbers[0]?.id}'`);
    expect(after[0]?.number).toBe(numbers[0]?.number);

    await site.selectOption(otherSiteId);
    await expect(page.getByText("Aucune échéance", { exact: true })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "L’export des échéances est indisponible." })).toHaveCount(0);

    harness.adminSql(`
      UPDATE app.membership_plans SET name='Abonnement annuel standard pour les nouveaux adhérents' WHERE id='${planId}';
      INSERT INTO app.customers(organization_id,site_id,first_name,last_name)
        SELECT '${organizationId}','${otherSiteId}', '=1+2', 'Équipe Casablanca ' || item
        FROM generate_series(1,50000) AS item;
      ANALYZE app.customers;
    `);
    harness.adminSql(`
      INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status)
        SELECT organization_id,site_id,id,'${planId}',
          (now() AT TIME ZONE 'Etc/GMT+11')::date - 5, (now() AT TIME ZONE 'Etc/GMT+11')::date,'active'
        FROM app.customers
        WHERE organization_id='${organizationId}' AND site_id='${otherSiteId}' AND first_name='=1+2';
    `);
    const largeExport = `/dashboard/deadlines/export?organization=${organizationId}&siteId=${otherSiteId}&view=today`;
    const large = await page.evaluate(async (url) => {
      const response = await fetch(url);
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Missing CSV stream");
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
      let chunks = 0;
      let bytes = 0;
      let content = "";
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        chunks++;
        bytes += next.value.byteLength;
        content += decoder.decode(next.value, { stream: true });
      }
      content += decoder.decode();
      const lines = content.trimEnd().split("\r\n");
      return {
        status: response.status,
        type: response.headers.get("content-type"),
        bytes,
        chunks,
        header: lines[0],
        rows: lines.length - 1,
        safeRows: lines.filter(line => line.startsWith("\"'=1+2 Équipe Casablanca ")).length,
      };
    }, largeExport);
    expect(large).toMatchObject({
      status: 200,
      type: "text/csv; charset=utf-8",
      header: '\uFEFF"Nom complet";"Matricule";"Site";"Formule";"Échéance";"Règlement"',
      rows: 50_001,
      safeRows: 50_000,
    });
    expect(large.bytes).toBeGreaterThan(4_500_000);
    expect(large.chunks).toBeGreaterThan(1);

    harness.adminSql(`
      WITH added AS (
        INSERT INTO app.customers(organization_id,site_id,first_name,last_name)
        SELECT '${organizationId}','${otherSiteId}', 'Overflow', 'Member ' || item
        FROM generate_series(1,10000) AS item
        RETURNING id,organization_id,site_id
      )
      INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status)
        SELECT organization_id,site_id,id,'${planId}',
          (now() AT TIME ZONE 'Etc/GMT+11')::date - 5, (now() AT TIME ZONE 'Etc/GMT+11')::date,'active'
        FROM added;
    `);
    const rejectedApi = await request.get(`${api}/export?siteId=${otherSiteId}&view=today`, { headers });
    expect(rejectedApi.status()).toBe(413);
    expect(rejectedApi.headers()["content-type"]).toContain("application/json");
    expect(rejectedApi.headers()["cache-control"]).toContain("no-store");
    expect(rejectedApi.headers()["content-disposition"]).toBeUndefined();
    expect(await rejectedApi.json()).toMatchObject({ code: "DEADLINE_EXPORT_TOO_LARGE" });
    expect(await rejectedApi.text()).not.toContain("Nom complet");

    const rejectedRelay = await page.evaluate(async url => {
      const response = await fetch(url);
      return { status: response.status, type: response.headers.get("content-type"),
        cache: response.headers.get("cache-control"), disposition: response.headers.get("content-disposition"),
        body: await response.text() };
    }, largeExport);
    expect(rejectedRelay.status).toBe(413);
    expect(rejectedRelay.type).toContain("application/json");
    expect(rejectedRelay.cache).toContain("no-store");
    expect(rejectedRelay.disposition).toBeNull();
    expect(JSON.parse(rejectedRelay.body)).toEqual({ code: "DEADLINE_EXPORT_TOO_LARGE" });
    expect(rejectedRelay.body).not.toContain("Nom complet");
    await view.selectOption("today");
    await expect(page).toHaveURL(({ searchParams }) => searchParams.get("view") === "today" || !searchParams.has("view"));
    await page.getByRole("button", { name: "Exporter en CSV" }).click();
    await expect(page.getByRole("alert")).toContainText("Affinez vos filtres et réessayez.");

    harness.adminSql(`UPDATE app.staff_memberships SET revoked_at=now() WHERE organization_id='${organizationId}'`);
    expect((await request.get(api, { headers })).status()).toBe(403);
    expect((await request.get(api + "/export", { headers })).status()).toBe(403);

    await page.context().clearCookies();
    await page.goto(`/dashboard/deadlines?organization=${organizationId}`);
    await expect(page).toHaveURL(/\/login(?:[?#]|$)/);
  } finally {
    harness.adminSql(`UPDATE app.staff_memberships SET revoked_at=now() WHERE organization_id='${organizationId}'`);
  }
});
