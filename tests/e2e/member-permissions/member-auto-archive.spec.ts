import { randomUUID } from "node:crypto";

import { expectContainedViewport, memberUrl, membersUrl, signIn } from "./browser-steps.ts";
import { expect, noCustomActionsTest } from "./journey-fixtures.ts";
import { JOURNEY_FIXTURES, LOCAL_WEB_URL } from "./local-harness.ts";

type Completion = { method: string; path: string; status: number };

const test = noCustomActionsTest.extend<{}, { completions: Completion[] }>({
  autoArchive: true,
  completions: [[], { scope: "worker" }],
  webApiResponseCompletion: [async ({ completions }, use) => {
    await use((completion) => { completions.push(completion); });
  }, { scope: "worker" }],
});

const heading = { name: "Archivage automatique", exact: true, level: 1 };

function archiveUrl(organizationId: string) {
  return `${LOCAL_WEB_URL}/dashboard/members/auto-archive?organization=${organizationId}`;
}

test("Owner is warned before an automatic archive, keeps one member and reactivates another", async ({ page, acceptance, browser, completions }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const { adminSql, queryRows } = acceptance.harness;
  const organizationId = randomUUID();
  const siteId = randomUUID();
  const kept = { id: randomUUID(), name: "Samir Garder" };
  const archived = { id: randomUUID(), name: "Nadia Archive" };
  const waiting = { id: randomUUID(), name: "Youssef Attente" };
  const members = [kept, archived, waiting];
  const archiveRequests = () => completions.filter(({ path }) => path.includes("/auto-archive"));

  await signIn(page, owner);
  adminSql(`
    INSERT INTO app.organizations(id, name, slug, status)
      VALUES ('${organizationId}', 'Journey Archive', 'journey-archive-${organizationId}', 'active');
    INSERT INTO app.sites(id, organization_id, name)
      VALUES ('${siteId}', '${organizationId}', 'Archive Site');
    INSERT INTO app.staff_memberships(organization_id, auth_user_id, role)
      VALUES ('${organizationId}', '${owner.userId}', 'owner');
  `);

  await test.step("the members list leads to an empty upcoming list", async () => {
    await page.goto(membersUrl(organizationId));
    await page.getByRole("link", { name: "Archivage automatique", exact: true }).click();
    await expect(page.getByRole("heading", heading)).toBeVisible();
    await expect(page.getByText("Aucun membre à archiver", { exact: true })).toBeVisible();
  });

  adminSql(`
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status, created_at)
      VALUES ${members.map(({ id, name }) => `('${id}', '${organizationId}', '${siteId}', '${name.split(" ")[0]}', '${name.split(" ")[1]}', 'active', now() - interval '300 days')`).join(", ")};
    INSERT INTO private.member_auto_archive_lease(singleton, owner_id, expires_at, epoch_started_at, last_batch_at)
      VALUES (true, gen_random_uuid(), now(), now() - interval '20 days', now());
    SELECT private.apply_member_auto_archive_batch(jsonb_agg(jsonb_build_object(
      'organizationId', c.organization_id, 'memberId', c.id, 'revision', gen_random_uuid(), 'action', 'notify',
      'nextActionAt', now() + interval '192 hours', 'anchorOn', (now() - interval '300 days')::date, 'reason', 'never_subscribed'
    ))) FROM app.customers c WHERE c.organization_id = '${organizationId}';
  `);
  const [dates] = queryRows(`
    SELECT to_char(today + 8, 'DD/MM/YYYY') AS archive_on, to_char(today + interval '6 months', 'DD/MM/YYYY') AS kept_until
    FROM (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date AS today) clock
  `);

  await test.step("one grouped notification opens the upcoming list with one API read", async () => {
    await page.goto(membersUrl(organizationId));
    await page.getByRole("button", { name: /^Notifications/ }).filter({ visible: true }).click();
    const before = archiveRequests().length;
    await page.getByRole("link").filter({ hasText: "3 membres seront bientôt archivés automatiquement. Vous pouvez les garder." }).click();
    await expect(page.getByRole("heading", heading)).toBeVisible();
    await expect(page.getByText("3 membres seront archivés automatiquement", { exact: true })).toBeVisible();
    for (const { name } of members) {
      const row = page.getByRole("listitem").filter({ hasText: name });
      await expect(row).toContainText(`Archivage prévu le ${String(dates?.archive_on)}`);
    }
    expect(archiveRequests().slice(before).map(({ method, status }) => ({ method, status })))
      .toEqual([{ method: "GET", status: 200 }]);
  });

  await test.step("the list fits a phone in light and dark modes", async () => {
    await expectContainedViewport(page, { path: archiveUrl(organizationId), width: 390, height: 844 });
    await expect(page.getByRole("button", { name: `Garder : ${kept.name}`, exact: true })).toBeInViewport();
    await page.getByRole("banner").getByRole("button", { name: /^Mode (?:clair|sombre)$/ }).click();
    await expect(page.getByRole("heading", heading)).toBeVisible();
    await expect(page.getByRole("button", { name: `Garder : ${kept.name}`, exact: true })).toBeInViewport();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(1);
  });

  await test.step("Garder works from the keyboard and removes the member from the list", async () => {
    const keep = page.getByRole("button", { name: `Garder : ${kept.name}`, exact: true });
    await keep.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: `Gardé jusqu’au ${String(dates?.kept_until)}` })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: kept.name })).toHaveCount(0);
    await expect(page.getByText("2 membres seront archivés automatiquement", { exact: true })).toBeVisible();
    expect(archiveRequests().filter(({ method }) => method === "POST").map(({ status }) => status)).toEqual([200]);
    expect(queryRows(`SELECT kept_on = (now() AT TIME ZONE 'Africa/Casablanca')::date AS kept_today, notice_revision
      FROM private.member_auto_archive_work WHERE customer_id = '${kept.id}'`))
      .toEqual([{ kept_today: true, notice_revision: null }]);
  });

  adminSql(`
    UPDATE private.member_auto_archive_work
      SET notice_delivered_at = now() - interval '8 days', next_action_at = now() - interval '1 minute'
      WHERE customer_id = '${archived.id}';
    SELECT private.apply_member_auto_archive_batch(jsonb_build_array(jsonb_build_object(
      'organizationId', w.organization_id, 'memberId', w.customer_id, 'revision', w.revision, 'action', 'archive'
    ))) FROM private.member_auto_archive_work w WHERE w.customer_id = '${archived.id}';
  `);

  await test.step("the summary notification opens the archived members of that day", async () => {
    await page.goto(membersUrl(organizationId));
    await page.getByRole("button", { name: /^Notifications/ }).filter({ visible: true }).click();
    await page.getByRole("link").filter({ hasText: "1 membre a été archivé automatiquement." }).click();
    await expect(page.getByRole("link", { name: "Archivés", exact: true })).toHaveAttribute("aria-current", "page");
    const rows = page.getByRole("listitem").filter({ hasText: archived.name });
    await expect(rows).toHaveCount(1);
    await expect(rows.getByText("Archivé", { exact: true })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: waiting.name })).toHaveCount(0);
  });

  await test.step("the history names GymTrack as the author", async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/history?organization=${organizationId}`);
    await expect(page.getByText(/GymTrack a archivé automatiquement/).first()).toBeVisible();
  });

  await test.step("Réactiver returns the member to the lists without the old notice", async () => {
    await page.goto(memberUrl(archived.id, organizationId));
    await page.getByRole("button", { name: "Réactiver", exact: true }).filter({ visible: true }).click();
    const dialog = page.getByRole("dialog", { name: "Réactiver ce membre ?", exact: true });
    await dialog.getByRole("button", { name: "Réactiver", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(queryRows(`SELECT c.archived_at, w.notice_revision, w.next_action_at <= now() AS due,
        (SELECT count(*)::integer FROM app.member_archive_events e WHERE e.customer_id = c.id AND e.action = 'returned') AS returned
      FROM app.customers c JOIN private.member_auto_archive_work w ON w.customer_id = c.id WHERE c.id = '${archived.id}'`))
      .toEqual([{ archived_at: null, notice_revision: null, due: true, returned: 1 }]);
    await page.goto(`${archiveUrl(organizationId)}&view=archived`);
    await expect(page.getByRole("listitem").filter({ hasText: archived.name }).getByText("Réactivé depuis", { exact: true })).toBeVisible();
  });

  await test.step("a manager sees no entry and is refused", async () => {
    const context = await browser.newContext();
    try {
      const managerPage = await context.newPage();
      await signIn(managerPage, JOURNEY_FIXTURES.manager);
      await managerPage.goto(membersUrl(owner.organizationId));
      await expect(managerPage.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(managerPage.getByRole("link", { name: "Archivage automatique", exact: true })).toHaveCount(0);
      await managerPage.goto(archiveUrl(owner.organizationId));
      await expect(managerPage.getByText("Seul le propriétaire de la salle peut ouvrir l’archivage automatique.", { exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
