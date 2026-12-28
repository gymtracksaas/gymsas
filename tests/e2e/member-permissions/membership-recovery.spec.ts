import { randomUUID } from 'node:crypto';
import { noCustomActionsTest as test, expect } from './journey-fixtures.ts';
import { signIn, chooseMembershipMember, choosePayment, oneMonthEnd } from './browser-steps.ts';
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from './local-harness.ts';

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(120_000);

test('a stale plan selection saves nothing, explains why and refreshed choices save exactly one membership', async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const site = JOURNEY_SITES.primary;
  const memberId = randomUUID();
  const stalePlanId = randomUUID();
  const currentPlanId = randomUUID();
  const stamp = randomUUID();
  const memberName = `Recovery${stamp} Member`;
  const stalePlanName = `${stamp} Recovery stale`;
  const currentPlanName = `${stamp} Recovery current`;
  const startDate = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const endDate = oneMonthEnd(startDate);
  const rows = () => acceptance.harness.queryRows(`SELECT customer_id::text, membership_plan_id::text, start_date::text, end_date::text, status FROM app.memberships WHERE customer_id = '${memberId}'`);

  try {
    await test.step('load real creation choices and fill the form', async () => {
      acceptance.harness.adminSql(`
        INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
          VALUES ('${memberId}', '${owner.organizationId}', '${site.id}', 'Recovery${stamp}', 'Member', 'active');
        INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price) VALUES
          ('${stalePlanId}', '${owner.organizationId}', '${stalePlanName}', 1, 300.00),
          ('${currentPlanId}', '${owner.organizationId}', '${currentPlanName}', 1, 200.00);
      `);
      await signIn(page, owner);
      await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/new?organization=${owner.organizationId}`);
      await page.getByRole('combobox', { name: 'Site', exact: true }).selectOption({ label: site.name });
      await page.getByLabel('Rechercher une formule', { exact: true }).fill(stamp);
      await expect(page).toHaveURL((url) => url.searchParams.get('planQ') === stamp);
      await chooseMembershipMember(page, `Recovery${stamp}`, memberName);
      await page.getByLabel('Formule', { exact: true }).selectOption({ label: `${stalePlanName} · 300,00 MAD` });
      const planSearch = page.getByLabel('Rechercher une formule', { exact: true });
      const planChoice = page.getByLabel('Formule', { exact: true });
      await planSearch.fill(currentPlanName);
      await expect(planChoice.locator(`option[value="${stalePlanId}"]`)).toHaveCount(0);
      await expect(planChoice, 'filtering out the selected plan requires a new choice').toHaveValue('');
      await planSearch.fill(stamp);
      await expect(planChoice.locator(`option[value="${stalePlanId}"]`)).toHaveCount(1);
      await expect(planChoice, 'broadening the filter keeps the choice empty').toHaveValue('');
      await planChoice.selectOption(stalePlanId);
      await page.getByLabel('Date de début', { exact: true }).fill(startDate);
      await choosePayment(page, 'Non payé');
      expect(rows(), 'no membership exists before the stale submission').toEqual([]);
    });

    await test.step('deactivate the selected plan while the filled form remains open', async () => {
      acceptance.harness.adminSql(`UPDATE app.membership_plans SET is_active = false WHERE id = '${stalePlanId}';`);
      const save = page.getByRole('button', { name: 'Enregistrer non payé · 300,00 MAD', exact: true });
      await save.click();
      await expect(page.getByRole('status').filter({ hasText: 'La formule a changé pendant la saisie.' }), 'the stale plan is explained').toContainText('Cette formule est inactive : choisissez une autre formule.');
      await expect(page, 'a rejected save keeps the user on creation').toHaveURL((url) => url.pathname === '/dashboard/memberships/new' && url.searchParams.get('organization') === owner.organizationId);
      await expect(save, 'an inactive plan cannot be sent again').toBeDisabled();
      expect(rows(), 'the rejected stale selection writes no membership').toEqual([]);
    });

    await test.step('refresh choices and submit an available plan', async () => {
      await page.getByLabel('Rechercher une formule', { exact: true }).fill(currentPlanName);
      const plans = page.getByLabel('Formule', { exact: true });
      await expect(plans.locator(`option[value="${currentPlanId}"]`), 'refresh retains the available plan').toHaveText(`${currentPlanName} · 200,00 MAD`);
      await expect(plans.locator(`option[value="${stalePlanId}"]`), 'refresh removes the inactive selection').toHaveCount(0);
      await chooseMembershipMember(page, `Recovery${stamp}`, memberName);
      await plans.selectOption({ label: `${currentPlanName} · 200,00 MAD` });
      await page.getByLabel('Date de début', { exact: true }).fill(startDate);
      await choosePayment(page, 'Non payé');
      await page.getByRole('button', { name: 'Enregistrer non payé · 200,00 MAD', exact: true }).click();
      await expect(page, 'the corrected save opens its scoped membership detail').toHaveURL((url) =>
        /^\/dashboard\/memberships\/[0-9a-f-]{36}$/.test(url.pathname) && url.searchParams.get('organization') === owner.organizationId);
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Détails de l’abonnement', exact: true }), 'the recovered result survives refresh').toBeVisible();
      await expect(page.getByRole('link', { name: memberName, exact: true }), 'the result belongs to the intended member').toHaveAttribute('href', `/dashboard/members/${memberId}?organization=${owner.organizationId}`);
      await expect(page.getByRole('link', { name: currentPlanName, exact: true }), 'the result uses the corrected plan').toHaveAttribute('href', `/dashboard/plans/${currentPlanId}?organization=${owner.organizationId}`);
      const startDetail = page.locator('dl > div').filter({ has: page.getByText('Date de début', { exact: true }) }).locator('dd');
      await expect(startDetail.getByText(startDate.split('-').reverse().join('/'), { exact: true }), 'the recovered result retains the chosen start date').toBeVisible();
      const endDetail = page.locator('dl > div').filter({ has: page.getByText("Fin d'abonnement", { exact: true }) }).locator('dd');
      await expect(endDetail.getByText(endDate.split('-').reverse().join('/'), { exact: true }), 'the recovered result retains the chosen end date').toBeVisible();
      expect(rows(), 'only the successful corrected submission creates a row').toEqual([{
        customer_id: memberId, membership_plan_id: currentPlanId, start_date: startDate, end_date: endDate, status: 'active',
      }]);
    });
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.membership_periods WHERE customer_id = '${memberId}';
      DELETE FROM app.memberships WHERE customer_id = '${memberId}';
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id IN ('${stalePlanId}', '${currentPlanId}');
    `);
  }
});
