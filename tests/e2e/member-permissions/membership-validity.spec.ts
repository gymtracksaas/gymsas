import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ownerFunctionalTest as test, expect } from './journey-fixtures.ts';
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from './local-harness.ts';

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(120_000);

test('the test browser applies the current, earlier and unaffected Morocco clock rules', async ({ page }) => {
  const table = JSON.parse(readFileSync(join(process.cwd(), 'scripts/db/morocco-clock.json'), 'utf8')) as Array<{ zone: string; instant: string; local: string }>;
  const answers = await page.evaluate(rows => rows.map(({ instant, zone }) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(instant)).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
  }), table);
  expect(answers).toEqual(table.map(row => row.local));
});

for (const scenario of [
  { label: 'À venir', startDays: 30, endDays: 90 },
  { label: 'Expiré', startDays: -90, endDays: -30 },
]) {
  test(`${scenario.label} validity is rendered independently of recorded Active status on details and history`, async ({ page, acceptance }) => {
    const owner = JOURNEY_FIXTURES.owner;
    const site = JOURNEY_SITES.primary;
    const memberId = randomUUID();
    const planId = randomUUID();
    const membershipId = randomUUID();
    const stamp = randomUUID();
    const memberName = `Validity${stamp} Member`;
    const planName = `Validity ${stamp}`;
    const now = Date.now();
    const startDate = new Date(now + scenario.startDays * 86_400_000).toISOString().slice(0, 10);
    const endDate = new Date(now + scenario.endDays * 86_400_000).toISOString().slice(0, 10);
    try {
      await test.step('arrange an Active recorded membership away from date boundaries', async () => {
        acceptance.harness.adminSql(`
          INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
            VALUES ('${memberId}', '${owner.organizationId}', '${site.id}', 'Validity${stamp}', 'Member', 'active');
          INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
            VALUES ('${planId}', '${owner.organizationId}', '${planName}', 1, 300.00);
          INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
            VALUES ('${membershipId}', '${owner.organizationId}', '${site.id}', '${memberId}', '${planId}', '${startDate}', '${endDate}', 'active');
        `);

      });
      await test.step('read computed validity with identity, dates and timezone on details', async () => {
        await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/${membershipId}?organization=${owner.organizationId}`);
        await expect(page.getByRole('heading', { name: 'Détails de l’abonnement', exact: true }), 'the arranged membership is readable').toBeVisible();
        await expect(page.getByRole('link', { name: memberName, exact: true }), 'detail identifies the arranged member').toHaveAttribute('href', `/dashboard/members/${memberId}?organization=${owner.organizationId}`);
        await expect(page.getByRole('link', { name: planName, exact: true }), 'detail identifies the arranged plan').toHaveAttribute('href', `/dashboard/plans/${planId}?organization=${owner.organizationId}`);
        await expect(page.getByText(scenario.label, { exact: true }), 'computed validity reflects the date interval').toBeVisible();
        await expect(page.getByText('Statut enregistré : Actif.', { exact: true }), 'the recorded status remains separately explained').toBeVisible();
        await expect(page.getByText(/Au .*Africa\/Casablanca\. La date de fin est incluse\./), 'the display explains its local-date basis').toBeVisible();
        await expect(page.getByText(startDate.split('-').reverse().join('/'), { exact: true }), 'start date is visible').toBeVisible();
        await expect(page.getByText(endDate.split('-').reverse().join('/'), { exact: true }), 'end date is visible').toBeVisible();
        await page.reload();
        await expect(page.getByText(scenario.label, { exact: true }), 'computed validity survives reload').toBeVisible();
      });
      await test.step('show the same computed validity in member history without changing stored status', async () => {
        await page.getByRole('link', { name: memberName, exact: true }).click();
        const historyLink = page.getByRole('link', { name: `Voir l’abonnement : ${planName}, ${startDate.split('-').reverse().join('/')}`, exact: true });
        await expect(historyLink, 'history identifies the same membership').toHaveAttribute('href', `/dashboard/memberships/${membershipId}?organization=${owner.organizationId}`);
        const row = page.getByRole('listitem').filter({ has: historyLink });
        await expect(row, 'history agrees with detail dates and computed validity').toContainText(`${startDate.split('-').reverse().join('/')} – ${endDate.split('-').reverse().join('/')} · ${scenario.label}`);
        expect(acceptance.harness.queryRows(`SELECT status, start_date::text, end_date::text FROM app.memberships WHERE id = '${membershipId}'`),
          'reading computed validity never rewrites the recorded status').toEqual([{ status: 'active', start_date: startDate, end_date: endDate }]);
      });
    } finally {
      acceptance.harness.adminSql(`
        DELETE FROM app.memberships WHERE customer_id = '${memberId}';
        DELETE FROM app.customers WHERE id = '${memberId}';
        DELETE FROM app.membership_plans WHERE id = '${planId}';
      `);
    }
  });
}
