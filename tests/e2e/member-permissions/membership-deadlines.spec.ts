import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect, noCustomActionsTest as test } from "./journey-fixtures.ts";
import { signIn } from "./browser-steps.ts";
import { JOURNEY_FIXTURES, JOURNEY_ORGANIZATIONS, JOURNEY_SITES, LOCAL_API_URL } from "./local-harness.ts";

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(120_000);

test("Owner views local membership deadlines, exports all matching rows and sees actual payment states", async ({ page, request, acceptance }) => {
  const journeyStarted = performance.now();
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
    const view = page.getByRole("combobox", { name: "Fin d’abonnement", exact: true });
    const lists = page.getByRole("navigation", { name: "Listes des échéances", exact: true });
    const site = page.getByRole("combobox", { name: "Site", exact: true });
    await expect(lists.getByRole("link", { name: "À renouveler", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(view).toHaveValue("");
    await view.selectOption("today");
    await expect(page).toHaveURL(({ searchParams }) => searchParams.get("ends") === "today");
    await site.selectOption(siteId);
    await expect(page).toHaveURL(({ searchParams }) => searchParams.get("siteId") === siteId);
    const table = page.getByRole("table");
    await expect(table.getByRole("row")).toHaveCount(26);
    await expect(table.getByText("Today elsewhere", { exact: false })).toHaveCount(0);
    await expect(table.getByText("Règlement non enregistré").first()).toBeVisible();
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
    expect(content).toMatch(/"'=1\+2 \u00c9quipe";"[1-9]\d{2,}"/);
    expect(content).not.toContain("Today elsewhere");

    const exportPath = "**/dashboard/deadlines/export?**";
    await page.route(exportPath, route => route.fulfill({ status: 503 }));
    await page.getByRole("button", { name: "Exporter en CSV" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "L’export des échéances est indisponible." })).toBeVisible();
    await expect(table.getByRole("row")).toHaveCount(3);
    await page.unroute(exportPath);

    const lateDownloads: string[] = [];
    const exportPageErrors: string[] = [];
    const recordDownload = (download: { suggestedFilename(): string }) => lateDownloads.push(download.suggestedFilename());
    const recordPageError = (error: Error) => exportPageErrors.push(error.message);
    page.on("download", recordDownload);
    page.on("pageerror", recordPageError);
    for (const stage of ["headers", "body"] as const) {
      await page.evaluate(stage => {
        const fetchOriginal = window.fetch;
        const root = document.documentElement;
        window.fetch = (input, init) => {
          if (typeof input !== "string" || !input.startsWith("/dashboard/deadlines/export?")) {
            return fetchOriginal(input, init);
          }

          const signal = init?.signal;
          const response = new Response(new ReadableStream({
            start(stream) {
              const finish = () => {
                stream.enqueue(new TextEncoder().encode("late export"));
                stream.close();
              };
              if (stage === "headers") finish();
              else signal?.addEventListener("abort", finish, { once: true });
            },
          }), { headers: { "content-type": "text/csv" } });
          root.dataset.deadlineExportStage = stage;
          signal?.addEventListener("abort", () => {
            root.dataset.deadlineExportAborted = stage;
            window.fetch = fetchOriginal;
          }, { once: true });
          if (stage === "body") return Promise.resolve(response);
          return new Promise(resolve => signal?.addEventListener("abort", () => resolve(response), { once: true }));
        };
      }, stage);
      await page.getByRole("button", { name: "Exporter en CSV" }).click();
      await expect(page.locator("html")).toHaveAttribute("data-deadline-export-stage", stage);
      await view.selectOption(stage === "headers" ? "ended" : "today");
      await expect(page.locator("html")).toHaveAttribute("data-deadline-export-aborted", stage);
      await expect(page.getByRole("button", { name: "Exporter en CSV" })).toBeEnabled();
      await expect(page.getByRole("alert").filter({ hasText: "L’export des échéances est indisponible." })).toHaveCount(0);
    }
    expect(lateDownloads).toEqual([]);
    expect(exportPageErrors).toEqual([]);
    page.off("download", recordDownload);
    page.off("pageerror", recordPageError);

    await view.selectOption("soon");
    await expect(table.getByRole("columnheader", { name: "Fin d'abonnement", exact: true })).toBeVisible();
    await expect(table.getByRole("row")).toHaveCount(5);
    await expect(table.getByText(/Tomorrow/)).toBeVisible();
    await expect(table.getByText(/Day seven/)).toBeVisible();
    const paidRow = table.getByRole("row").filter({ hasText: "Upcoming paid" });
    await expect(paidRow.getByRole("cell", { name: "Payé", exact: true })).toBeVisible();
    await expect(paidRow.getByRole("checkbox")).toHaveAccessibleName(/^Sélectionner Upcoming paid Équipe /);
    await expect(paidRow.getByRole("button", { name: "Voir le reçu", exact: true })).toBeVisible();
    await expect(table.getByRole("row").filter({ hasText: "Upcoming exempt" }).getByText("Gratuit", { exact: true })).toBeVisible();
    await expect(table.getByText(/Day eight/)).toHaveCount(0);

    await expect(page.getByText("Total à encaisser")).toHaveCount(0);
    await lists.getByRole("link", { name: "À encaisser", exact: true }).click();
    await expect(page).toHaveURL(({ searchParams }) => searchParams.get("view") === "unpaid" && searchParams.get("siteId") === siteId);
    await expect(table.getByRole("columnheader", { name: "Paiement dû le", exact: true })).toBeVisible();
    await expect(table.getByRole("row")).toHaveCount(3);
    await expect(table.getByRole("row").filter({ hasText: "Overdue fixture" })).toContainText("jours de retard");
    await expect(table.getByRole("row").filter({ hasText: "Due today fixture" })).toContainText("À payer aujourd’hui");
    await expect(table.getByText(/Paid fixture/)).toHaveCount(0);
    await expect(page.getByText("Total à encaisser")).toContainText(/600,00\sMAD/);
    await page.getByRole("combobox", { name: "Retard", exact: true }).selectOption("over-30");
    await expect(table.getByRole("row")).toHaveCount(2);
    await expect(page.getByText("Total à encaisser")).toContainText(/300,00\sMAD/);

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
    expect((await request.get(`${api}/export?siteId=${JOURNEY_SITES.foreign.id}`, { headers })).status()).toBe(403);
    const emptyExport = await request.get(`${api}/export?siteId=${otherSiteId}&view=upcoming`, { headers });
    expect(emptyExport.status()).toBe(200);
    expect(await emptyExport.text()).toBe('\uFEFF"Nom complet";"Matricule";"Site";"Formule";"Fin d\'abonnement";"Règlement"\r\n');
    const emptyOverdueExport = await request.get(`${api}/export?siteId=${otherSiteId}&view=overdue`, { headers });
    expect(emptyOverdueExport.status()).toBe(200);
    expect(await emptyOverdueExport.text()).toBe('\uFEFF"Nom complet";"Matricule";"Site";"Formule";"Paiement dû le";"Règlement"\r\n');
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
    const rows = (await repeatedMember.json()).items as Array<{ name: string; membershipId: string; memberCode: string }>;
    const matching = rows.filter(item => item.name === "Today 1 Équipe");
    expect(matching).toHaveLength(2);
    expect(new Set(matching.map(item => item.membershipId)).size).toBe(2);
    expect(new Set(matching.map(item => item.memberCode)).size).toBe(1);
    expect(matching[0]?.memberCode).toMatch(/^[1-9]\d{2,}$/);

    const creations = await Promise.all(["Concurrent one", "Concurrent two"].map(firstName =>
      request.post(`${LOCAL_API_URL}/members`, { headers, data: { siteId, firstName, lastName: "Deadline" } })));
    expect(creations.map(result => result.status())).toEqual([201, 201]);
    const codes = harness.queryRows(`SELECT id,member_code::text AS code FROM app.customers WHERE organization_id='${organizationId}' AND first_name LIKE 'Concurrent %'`);
    expect(new Set(codes.map(row => row.code)).size).toBe(2);
    harness.adminSql(`UPDATE app.customers SET first_name='Renamed',site_id='${otherSiteId}' WHERE id='${codes[0]?.id}'`);
    const after = harness.queryRows(`SELECT member_code::text AS code FROM app.customers WHERE id='${codes[0]?.id}'`);
    expect(after[0]?.code).toBe(codes[0]?.code);

    await site.selectOption(otherSiteId);
    await expect(page.getByText("Rien à encaisser", { exact: true })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "L’export des échéances est indisponible." })).toHaveCount(0);

    const customerStarted = performance.now();
    harness.adminSql(`
      UPDATE app.membership_plans SET name='Abonnement annuel standard pour les nouveaux adhérents' WHERE id='${planId}';
      INSERT INTO app.customers(organization_id,site_id,first_name,last_name)
        SELECT '${organizationId}','${otherSiteId}', '=1+2', 'Équipe Casablanca ' || item
        FROM generate_series(1,50000) AS item;
      ANALYZE app.customers;
    `);
    const customerMs = performance.now() - customerStarted;
    const membershipStarted = performance.now();
    harness.adminSql(`
      INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status)
        SELECT organization_id,site_id,id,'${planId}',
          (now() AT TIME ZONE 'Etc/GMT+11')::date - 5, (now() AT TIME ZONE 'Etc/GMT+11')::date,'active'
        FROM app.customers
        WHERE organization_id='${organizationId}' AND site_id='${otherSiteId}' AND first_name='=1+2';
      ANALYZE app.memberships;
    `);
    const membershipMs = performance.now() - membershipStarted;
    const largeExport = `/dashboard/deadlines/export?organization=${organizationId}&siteId=${otherSiteId}&view=today`;
    const large = await page.evaluate(async (url) => {
      const started = performance.now();
      const response = await fetch(url);
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Missing CSV stream");
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
      let chunks = 0;
      let bytes = 0;
      let firstByteMs = 0;
      let content = "";
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        if (chunks === 0) firstByteMs = performance.now() - started;
        chunks++;
        bytes += next.value.byteLength;
        content += decoder.decode(next.value, { stream: true });
      }
      content += decoder.decode();
      const lines = content.trimEnd().split("\r\n");
      return {
        status: response.status,
        type: response.headers.get("content-type"),
        disposition: response.headers.get("content-disposition"),
        bytes,
        chunks,
        firstByteMs,
        transferMs: performance.now() - started,
        header: lines[0],
        rows: lines.length - 1,
        safeRows: lines.filter(line => line.startsWith("\"'=1+2 Équipe Casablanca ")).length,
      };
    }, largeExport);
    expect(large).toMatchObject({
      status: 200,
      type: "text/csv; charset=utf-8",
      header: '\uFEFF"Nom complet";"Matricule";"Site";"Formule";"Fin d\'abonnement";"Règlement"',
      rows: 50_001,
      safeRows: 50_000,
    });
    expect(large.bytes).toBeGreaterThan(4_500_000);
    expect(large.chunks).toBeGreaterThan(1);
    expect(large.disposition).toContain("gymtrack-echeances.csv");

    const addMemberships = (offset: number, count: number) => {
      const started = performance.now();
      harness.adminSql(`
      INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date,status)
        SELECT organization_id,site_id,id,'${planId}',
          (now() AT TIME ZONE 'Etc/GMT+11')::date - 5, (now() AT TIME ZONE 'Etc/GMT+11')::date,'active'
        FROM app.customers
        WHERE organization_id='${organizationId}' AND site_id='${otherSiteId}' AND first_name='=1+2'
        ORDER BY id OFFSET ${offset} LIMIT ${count};
      `);
      const insertMs = performance.now() - started;
      const matching = harness.queryRows(`
        SELECT count(*)::int AS matching_count
        FROM app.memberships m
        JOIN app.customers c ON c.id = m.customer_id
        WHERE m.organization_id = '${organizationId}' AND m.site_id = '${otherSiteId}'
          AND m.membership_plan_id = '${planId}' AND m.status = 'active'
          AND m.end_date = (now() AT TIME ZONE 'Etc/GMT+11')::date AND c.first_name = '=1+2';
      `);
      expect(matching).toEqual([{ matching_count: 50_000 + offset + count }]);
      return insertMs;
    };
    const assertBoundary = async (expectedRows: number) => {
      const started = performance.now();
      const response = await request.get(`${api}/export?siteId=${otherSiteId}&view=today`, { headers });
      expect(response.status()).toBe(200);
      expect(response.headers()["cache-control"]).toContain("no-store");
      const csv = await response.text();
      expect(csv.startsWith("\uFEFF\"Nom complet\"")).toBe(true);
      expect(csv.trimEnd().split("\r\n")).toHaveLength(expectedRows + 1);
      return performance.now() - started;
    };
    const overflowMs = addMemberships(0, 9_998);
    const belowCapApiMs = await assertBoundary(59_999);
    const atCapInsertMs = addMemberships(9_998, 1);
    const atCapApiMs = await assertBoundary(60_000);
    const overCapInsertMs = addMemberships(9_999, 1);
    const rejectedApiStarted = performance.now();
    const rejectedApi = await request.get(`${api}/export?siteId=${otherSiteId}&view=today`, { headers });
    expect(rejectedApi.status()).toBe(413);
    expect(rejectedApi.headers()["content-type"]).toContain("application/json");
    expect(rejectedApi.headers()["cache-control"]).toContain("no-store");
    expect(rejectedApi.headers()["content-disposition"]).toBeUndefined();
    const rejectedBody = await rejectedApi.text();
    expect(JSON.parse(rejectedBody)).toMatchObject({ code: "DEADLINE_EXPORT_TOO_LARGE" });
    expect(rejectedBody).not.toMatch(/\uFEFF|Nom complet/);

    const overCapApiMs = performance.now() - rejectedApiStarted;

    await view.selectOption("today");
    await expect(page).toHaveURL(({ searchParams }) =>
      searchParams.get("siteId") === otherSiteId && (searchParams.get("view") ?? "today") === "today");
    await expect(table.getByText(/Équipe Casablanca/).first()).toBeVisible();
    const exportButton = page.getByRole("button", { name: "Exporter en CSV" });
    const downloads: string[] = [];
    const onDownload = (download: { suggestedFilename(): string }) => downloads.push(download.suggestedFilename());
    page.on("download", onDownload);
    const overflowStarted = performance.now();
    const [rejectedRelay] = await Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname === "/dashboard/deadlines/export" &&
          url.searchParams.get("siteId") === otherSiteId && url.searchParams.get("view") === "today";
      }),
      exportButton.click(),
    ]);
    expect(rejectedRelay.status()).toBe(413);
    expect(rejectedRelay.headers()["content-type"]).toContain("application/json");
    expect(rejectedRelay.headers()["cache-control"]).toContain("no-store");
    expect(rejectedRelay.headers()["content-disposition"]).toBeUndefined();
    const relayBody = await rejectedRelay.text();
    expect(JSON.parse(relayBody)).toEqual({ code: "DEADLINE_EXPORT_TOO_LARGE" });
    expect(relayBody).not.toMatch(/\uFEFF|Nom complet/);
    await expect(page.getByRole("alert").filter({ hasText: "Affinez vos filtres et réessayez." })).toBeVisible();
    await expect(exportButton).toBeEnabled();
    expect(downloads).toHaveLength(0);
    const overflowInteractionMs = performance.now() - overflowStarted;
    await site.selectOption(siteId);
    await expect(page).toHaveURL(({ searchParams }) => searchParams.get("siteId") === siteId);
    await expect(table.getByText(/Today /).first()).toBeVisible();
    const [retryDownload] = await Promise.all([page.waitForEvent("download"), exportButton.click()]);
    expect(retryDownload.suggestedFilename()).toBe("gymtrack-echeances.csv");
    page.off("download", onDownload);

    harness.adminSql(`UPDATE app.staff_memberships SET revoked_at=now() WHERE organization_id='${organizationId}'`);
    expect((await request.get(api, { headers })).status()).toBe(403);
    expect((await request.get(api + "/export", { headers })).status()).toBe(403);

    await page.context().clearCookies();
    await page.goto(`/dashboard/deadlines?organization=${organizationId}`);
    await expect(page).toHaveURL(/\/login(?:[?#]|$)/);
    await test.info().attach("CSV fixture and stream timings", {
      contentType: "application/json",
      body: JSON.stringify({
        customerMs, membershipMs, overflowMs, atCapInsertMs, overCapInsertMs,
        firstByteMs: large.firstByteMs, transferMs: large.transferMs, bytes: large.bytes,
        chunks: large.chunks, belowCapApiMs, atCapApiMs, overCapApiMs, overflowInteractionMs,
        journeyMs: performance.now() - journeyStarted,
      }),
    });
  } finally {
    harness.adminSql(`UPDATE app.staff_memberships SET revoked_at=now() WHERE organization_id='${organizationId}'`);
  }
});
