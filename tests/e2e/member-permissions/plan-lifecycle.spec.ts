import { randomUUID } from 'node:crypto';
import { noCustomActionsTest as test, expect } from './journey-fixtures.ts';
import { signIn } from './browser-steps.ts';
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from './local-harness.ts';

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(120_000);

test('Owner plan edits persist and deactivation preserves history while removing new-membership choices', async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const site = JOURNEY_SITES.primary;
  const memberId = randomUUID();
  const planId = randomUUID();
  const fallbackPlanId = randomUUID();
  const membershipId = randomUUID();
  const stamp = randomUUID();
  const planName = `${stamp} Lifecycle`;
  const updatedName = `${stamp} Updated`;
  const fallbackName = `${stamp} Available`;
  const description = `Edited description ${stamp}`;
  const startDate = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const endDate = new Date(Date.now() + 300 * 86_400_000).toISOString().slice(0, 10);
  const planUrl = `${LOCAL_WEB_URL}/dashboard/plans/${planId}?organization=${owner.organizationId}`;
  const membershipUrl = `${LOCAL_WEB_URL}/dashboard/memberships/${membershipId}?organization=${owner.organizationId}`;

  try {
    await test.step('arrange a plan with an existing membership', async () => {
      acceptance.harness.adminSql(`
        INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
          VALUES ('${memberId}', '${owner.organizationId}', '${site.id}', 'Lifecycle${stamp}', 'Member', 'active');
        INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price) VALUES
          ('${planId}', '${owner.organizationId}', '${planName}', 1, 300.00),
          ('${fallbackPlanId}', '${owner.organizationId}', '${fallbackName}', 1, 200.00);
        INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
          VALUES ('${membershipId}', '${owner.organizationId}', '${site.id}', '${memberId}', '${planId}', '${startDate}', '${endDate}', 'active');
      `);
      await signIn(page, owner);
      await page.goto(planUrl);
    });

    await test.step('edit the plan through its real form and refresh the saved details', async () => {
      await page.getByRole('link', { name: 'Modifier la formule', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Modifier la formule' })).toBeVisible();
      await page.getByLabel('Nom de la formule', { exact: true }).fill(updatedName);
      await page.getByLabel('Description', { exact: true }).fill(description);
      await page.getByLabel('Durée (mois)', { exact: true }).fill('3');
      await page.getByLabel('Prix', { exact: true }).fill('350.5');
      await expect(page.getByLabel('Devise', { exact: true })).toHaveValue('MAD');
      await expect(page.getByLabel('Devise', { exact: true })).not.toBeEditable();
      await page.getByRole('button', { name: 'Enregistrer la formule', exact: true }).click();
      await expect(page, 'saving returns to this plan in the same organization').toHaveURL(planUrl);
      await expect(page.getByRole('heading', { name: updatedName, exact: true }), 'the plan page shows the new name without a reload').toBeVisible();
      await page.reload();
      await expect(page.getByRole('heading', { name: updatedName, exact: true }), 'the updated name survives refresh').toBeVisible();
      await expect(page.getByText('350,50 MAD', { exact: true }), 'the exact edited price is rendered').toBeVisible();
      await expect(page.getByText('3 mois', { exact: true }), 'the edited duration is rendered').toBeVisible();
      await expect(page.getByText(description, { exact: true }), 'the edited description is rendered').toBeVisible();
      expect(acceptance.harness.queryRows(`SELECT name, description, duration_months, price::text, currency, is_active FROM app.membership_plans WHERE id = '${planId}'`),
        'the persisted plan matches all edited fields').toEqual([{ name: updatedName, description, duration_months: 3, price: '350.50', currency: 'MAD', is_active: true }]);
    });

    await test.step('deactivate the plan without rewriting its existing membership', async () => {
      await page.getByRole('link', { name: 'Modifier la formule', exact: true }).click();
      await page.getByLabel('Statut', { exact: true }).selectOption({ label: 'Inactive' });
      await page.getByRole('button', { name: 'Enregistrer la formule', exact: true }).click();
      await expect(page, 'deactivation returns to plan details').toHaveURL(planUrl);
      await page.reload();
      await expect(page.getByText('Inactive', { exact: true }), 'deactivation survives refresh').toBeVisible();
      expect(acceptance.harness.queryRows(`SELECT is_active FROM app.membership_plans WHERE id = '${planId}'`), 'the inactive state is stored').toEqual([{ is_active: false }]);
      await page.goto(membershipUrl);
      await expect(page.getByRole('heading', { name: 'Détails de l’abonnement', exact: true }), 'existing membership remains readable').toBeVisible();
      await expect(page.getByRole('link', { name: updatedName, exact: true }), 'history still links the same inactive plan').toHaveAttribute('href', `/dashboard/plans/${planId}?organization=${owner.organizationId}`);
      await expect(page.getByText(startDate.split('-').reverse().join('/'), { exact: true }), 'the original start date remains visible').toBeVisible();
      await expect(page.getByText(endDate.split('-').reverse().join('/'), { exact: true }), 'the original end date remains visible').toBeVisible();
      expect(acceptance.harness.queryRows(`SELECT membership_plan_id::text, start_date::text, end_date::text, status FROM app.memberships WHERE id = '${membershipId}'`),
        'plan edits preserve recorded membership dates and status').toEqual([{ membership_plan_id: planId, start_date: startDate, end_date: endDate, status: 'active' }]);
    });

    await test.step('filter the plan list by name and status as each field changes', async () => {
      await page.goto(`${LOCAL_WEB_URL}/dashboard/plans?organization=${owner.organizationId}`);
      const search = page.getByLabel('Rechercher des formules');
      await search.fill(stamp.slice(1));
      await expect(page.getByText('Aucune formule ne correspond', { exact: true })).toBeVisible();
      await search.fill(stamp);
      const results = page.getByRole('link', { name: 'Voir la formule', exact: true });
      await expect(results).toHaveCount(2);
      await page.getByLabel('Statut', { exact: true }).selectOption('inactive');
      await expect(results).toHaveCount(1);
      await expect(page.getByText(updatedName, { exact: true })).toBeVisible();
    });

    await test.step('offer active plans and exclude the inactive plan for new memberships', async () => {
      let releaseScripts!: () => void;
      const scripts = new Promise<void>((resolve) => { releaseScripts = resolve; });
      const pattern = /\/_next\/static\/.*\.js(?:\?|$)/;
      const siteFilter = page.getByRole('combobox', { name: 'Site', exact: true });
      const planFilter = page.getByLabel('Rechercher une formule', { exact: true });
      await page.route(pattern, async (route) => {
        await scripts;
        await route.continue();
      });
      try {
        await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/new?organization=${owner.organizationId}`, { waitUntil: 'commit' });
        await expect(
          page.getByRole('combobox', { name: 'Site', exact: true, includeHidden: true }),
          'the site filter waits for client hydration',
        ).toBeDisabled();
        await expect(planFilter).toBeDisabled();
      } finally {
        releaseScripts();
        await page.unrouteAll({ behavior: 'wait' });
      }
      await siteFilter.selectOption(site.id);
      await planFilter.fill(stamp);
      await expect(page).toHaveURL(({ searchParams }) =>
        searchParams.get('siteId') === site.id &&
        searchParams.get('planQ') === stamp);
      await expect(siteFilter).toHaveValue(site.id);
      const plans = page.getByLabel('Formule', { exact: true });
      await expect(plans, 'the creation form loads usable plan choices').toBeVisible();
      await expect(plans.locator(`option[value="${fallbackPlanId}"]`), 'an active comparison plan remains selectable').toHaveText(`${fallbackName} · 200,00 MAD`);
      await expect(plans.locator(`option[value="${planId}"]`), 'the inactive plan cannot be selected for a new membership').toHaveCount(0);
    });
  } finally {
    acceptance.harness.adminSql(`
      DELETE FROM app.memberships WHERE customer_id = '${memberId}';
      DELETE FROM app.customers WHERE id = '${memberId}';
      DELETE FROM app.membership_plans WHERE id IN ('${planId}', '${fallbackPlanId}');
    `);
  }
});

test('Owner plan price keeps a typed or pasted decimal comma as the exact saved amount', async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const site = JOURNEY_SITES.primary;
  const stamp = randomUUID();
  const planName = `${stamp} Decimal comma`;

  try {
    await signIn(page, owner);
    await page.goto(`${LOCAL_WEB_URL}/dashboard/plans/new?organization=${owner.organizationId}`);
    await page.getByLabel('Nom de la formule', { exact: true }).fill(planName);
    const price = page.getByLabel('Prix', { exact: true });
    await price.pressSequentially('300,00');
    await expect(price, 'the comma is kept in the field').toHaveValue('300,00');
    await expect(page.getByText('Montant à confirmer : 300,00 MAD', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Ajouter la formule', exact: true }).click();
    await expect(page).toHaveURL(({ pathname, searchParams }) =>
      pathname === '/dashboard/plans' && searchParams.get('organization') === owner.organizationId);
    await expect(page.getByRole('status').filter({ hasText: 'Formule créée :' })).toHaveText(`Formule créée : ${planName}`);
    await expect(page.locator('li', { hasText: planName }).first()).toContainText('300,00 MAD');
    const [created] = acceptance.harness.queryRows(
      `SELECT id::text, price::text FROM app.membership_plans WHERE organization_id = '${owner.organizationId}' AND name = '${planName}'`);
    if (!created) throw new Error('the created plan was not found');
    const planId = String(created.id);
    expect(created.price, 'the typed comma amount is stored as 300.00').toBe('300.00');

    await page.goto(`${LOCAL_WEB_URL}/dashboard/plans/${planId}?organization=${owner.organizationId}`);
    await page.getByRole('link', { name: 'Modifier la formule', exact: true }).click();
    const editPrice = page.getByLabel('Prix', { exact: true });
    await editPrice.fill('');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => navigator.clipboard.writeText('299,90'));
    await editPrice.focus();
    await page.keyboard.press('ControlOrMeta+V');
    await expect(editPrice, 'the pasted comma is kept in the field').toHaveValue('299,90');
    await expect(page.getByText('Montant à confirmer : 299,90 MAD', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Enregistrer la formule', exact: true }).click();
    await expect(page).toHaveURL(`${LOCAL_WEB_URL}/dashboard/plans/${planId}?organization=${owner.organizationId}`);
    await page.reload();
    await expect(page.getByText('299,90 MAD', { exact: true }), 'the exact amount survives a reload').toBeVisible();
    expect(acceptance.harness.queryRows(`SELECT price::text FROM app.membership_plans WHERE id = '${planId}'`),
      'the pasted comma amount is stored as 299.90').toEqual([{ price: '299.90' }]);

    await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/new?organization=${owner.organizationId}`);
    await page.getByRole('combobox', { name: 'Site', exact: true }).selectOption(site.id);
    await page.getByLabel('Rechercher une formule', { exact: true }).fill(stamp);
    await expect(page.getByLabel('Formule', { exact: true }).locator(`option[value="${planId}"]`),
      'the signup flow offers the exact saved amount').toHaveText(`${planName} · 299,90 MAD`);
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.membership_plans WHERE organization_id = '${owner.organizationId}' AND name = '${planName}'`);
  }
});
