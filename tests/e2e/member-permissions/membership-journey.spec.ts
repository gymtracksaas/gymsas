import { randomUUID } from 'node:crypto';
import { captureProofScreenshot } from '../proof-screenshot.ts';
import { test, expect } from './journey-fixtures.ts';
import { signIn, signOut, chooseMembershipMember, choosePayment, expectNoMembershipMember, oneMonthEnd } from './browser-steps.ts';
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from './local-harness.ts';

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(120_000);

function dayOffset(days: number): string {
  const base = new Date();
  const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
  const month = String(day.getMonth() + 1).padStart(2, '0');
  const date = String(day.getDate()).padStart(2, '0');
  return `${day.getFullYear()}-${month}-${date}`;
}

function organizationOf(url: string): string | null {
  return new URL(url).searchParams.get('organization');
}

function columnText(row: Record<string, unknown> | undefined, key: string): string {
  const value = row?.[key];
  if (typeof value !== 'string') throw new Error(`expected text column ${key}`);
  return value;
}

const activePlanPath = "/membership-plans?limit=100&offset=0&isActive=true";
type PlanTraffic = { requests: string[]; fail: boolean };
const planTest = test.extend<{}, { planTraffic: PlanTraffic }>({
  planTraffic: [{ requests: [], fail: false }, { scope: "worker" }],
  webApiResponseStatus: async ({ planTraffic }, use) => {
    await use(({ method, path }) => {
      if (method === "GET" && (path === "/membership-plans" || path.startsWith("/membership-plans?"))) {
        planTraffic.requests.push(path);
        if (planTraffic.fail) return 503;
      }
    });
  },
});

planTest('Create membership explains empty plan results and keeps the dialog context when clearing search', async ({ page, acceptance, planTraffic }, testInfo) => {
  const { harness } = acceptance;
  const { owner, manager } = JOURNEY_FIXTURES;
  const organization = randomUUID();
  const site = randomUUID();
  const staffMembership = randomUUID();
  const member = randomUUID();
  const plan = randomUUID();
  const listPath = `/dashboard/memberships?organization=${organization}`;
  const createPath = `/dashboard/memberships/new?organization=${organization}&siteId=${site}`;
  harness.adminSql(`
    INSERT INTO app.organizations(id, name, slug, status) VALUES ('${organization}', 'Membership test', 'membership-${organization}', 'active');
    INSERT INTO app.staff_memberships(organization_id, auth_user_id, role) VALUES ('${organization}', '${owner.userId}', 'owner');
    INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role) VALUES ('${staffMembership}', '${organization}', '${manager.userId}', 'manager');
    INSERT INTO app.sites(id, organization_id, name, timezone) VALUES ('${site}', '${organization}', 'Membership site', 'Africa/Casablanca');
    INSERT INTO app.site_assignments(organization_id, staff_membership_id, site_id) VALUES ('${organization}', '${staffMembership}', '${site}');
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES ('${member}', '${organization}', '${site}', 'Mina', 'Test', 'active');
  `);

  await signIn(page, manager);
  await page.goto(listPath);
  await page.getByRole('link', { name: 'Créer un abonnement', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Créer un abonnement' });
  const siteField = dialog.getByRole('combobox', { name: 'Site', exact: true });
  await expect(dialog.getByText('Choisissez un site pour voir ses membres.')).toBeVisible();
  const beforeSite = planTraffic.requests.length;
  await siteField.selectOption(site);
  await expect(page).toHaveURL(createPath);
  await test.step('explain the empty active catalog to Staff', async () => {
    await captureProofScreenshot(page, testInfo, 'staff-empty-catalog');
    await expect(dialog.getByRole('heading', { name: 'Aucune formule active' }), 'staff see active plan setup guidance').toBeVisible();
  });
  await expect(dialog.getByText('Demandez au propriétaire d’ajouter ou de réactiver une formule avant de créer un abonnement.')).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Ouvrir les formules' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Créer un abonnement' })).toHaveCount(0);
  expect(planTraffic.requests.slice(beforeSite), 'site selection needs only its normal active plan request').toEqual([activePlanPath]);

  await dialog.getByRole('link', { name: 'Retour aux abonnements' }).click();
  await page.getByRole('button', { name: 'Abandonner', exact: true }).click();
  await expect(dialog).toBeHidden();
  await signOut(page);
  await expect(page).toHaveURL(/\/$/);
  harness.adminSql(`
    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, is_active) VALUES ('${plan}', '${organization}', 'Monthly', 1, 300, false);
  `);
  await signIn(page, owner);
  await page.goto(createPath);
  await expect(page.getByRole('heading', { name: 'Aucune formule active' })).toBeVisible();
  await captureProofScreenshot(page, testInfo, 'owner-inactive-catalog');
  await page.getByRole('link', { name: 'Ouvrir les formules' }).click();
  await expect(page).toHaveURL(`/dashboard/plans?organization=${organization}`);

  planTraffic.fail = true;
  await page.goto(createPath);
  await expect(page.getByRole('heading', { name: 'Abonnements indisponibles' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Aucune formule active/ })).toHaveCount(0);
  planTraffic.fail = false;

  harness.adminSql(`UPDATE app.membership_plans SET is_active=true WHERE id='${plan}';`);
  await page.goto(listPath);
  await page.getByRole('link', { name: 'Créer un abonnement', exact: true }).click();
  await siteField.selectOption(site);
  const memberField = dialog.getByRole('combobox', { name: 'Membre actif' });
  await memberField.fill('Mina');
  const planSearch = dialog.getByRole('textbox', { name: 'Rechercher une formule', exact: true });
  const beforeSearch = planTraffic.requests.length;
  await planSearch.fill('No such plan');
  await expect(dialog.getByRole('heading', { name: 'Aucune formule active ne correspond' })).toBeVisible();
  expect(planTraffic.requests.slice(beforeSearch), 'a filtered empty result needs a single filtered request').toEqual([`${activePlanPath}&q=No+such+plan`]);
  await captureProofScreenshot(page, testInfo, 'owner-no-matching-plans');

  const beforeClear = planTraffic.requests.length;
  await dialog.getByRole('link', { name: 'Effacer la recherche' }).click();
  await expect(page).toHaveURL(createPath);
  await expect(siteField).toHaveValue(site);
  await expect(planSearch).toHaveValue('');
  await expect(memberField).toHaveValue('Mina');
  await expect(dialog.getByRole('option', { name: 'Monthly · 300,00 MAD' })).toHaveCount(1);
  expect(planTraffic.requests.slice(beforeClear), 'clearing uses the normal unfiltered plan request').toEqual([activePlanPath]);
  await captureProofScreenshot(page, testInfo, 'owner-cleared-plan-search');

  await planSearch.fill('Monthly');
  await expect(page).toHaveURL(`${createPath}&planQ=Monthly`);
  await dialog.getByRole('button', { name: 'Afficher les membres' }).click();
  await dialog.getByRole('option', { name: 'Mina Test', exact: false }).click();
  await expect(memberField).toHaveValue('Mina Test');
  await dialog.getByLabel('Formule', { exact: true }).selectOption(plan);
  await dialog.getByLabel('Date de début', { exact: true }).fill(dayOffset(0));
  const create = dialog.getByRole('button', { name: 'Choisir le paiement', exact: true });
  await expect(create, 'saving needs a payment choice').toBeDisabled();
  await choosePayment(dialog, 'Non payé');
  await dialog.getByRole('button', { name: 'Enregistrer non payé · 300,00 MAD', exact: true }).click();
  await page.getByRole('dialog', { name: 'Abonnement créé' }).getByRole('link', { name: 'Voir l’abonnement' }).click();
  await expect(page).toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/);
  expect(harness.queryRows(`SELECT id FROM app.memberships WHERE customer_id='${member}' AND membership_plan_id='${plan}'`)).toHaveLength(1);
});

test('standard creation filters member choices by site and saves only the chosen member and plan (regression: cross-site member leakage and wrong-plan save)', async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const organizationId = owner.organizationId;
  const primarySite = JOURNEY_SITES.primary;
  const otherSite = JOURNEY_SITES.secondary;
  const stamp = randomUUID();
  const memberId = randomUUID();
  const otherMemberId = randomUUID();
  const planId = randomUUID();
  const otherPlanId = randomUUID();
  const memberName = `Choice${stamp} Primary`;
  const otherMemberName = `Choice${stamp} Secondary`;
  const planName = `Choice Plan ${stamp} A`;
  const otherPlanName = `Choice Plan ${stamp} B`;
  const startDate = dayOffset(-10);
  const endDate = oneMonthEnd(startDate);

  await test.step('arrange two members at different sites and two plans', async () => {
    acceptance.harness.adminSql(`
      INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES
        ('${memberId}', '${organizationId}', '${primarySite.id}', 'Choice${stamp}', 'Primary', 'active'),
        ('${otherMemberId}', '${organizationId}', '${otherSite.id}', 'Choice${stamp}', 'Secondary', 'active');
      INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price) VALUES
        ('${planId}', '${organizationId}', '${planName}', 1, 120.00),
        ('${otherPlanId}', '${organizationId}', '${otherPlanName}', 1, 450.00);
    `);
  });

  await test.step('sign in and open standard membership creation', async () => {
    await signIn(page, owner);
    await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships?organization=${encodeURIComponent(organizationId)}`);
    await page.getByRole('link', { name: 'Créer un abonnement', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Créer un abonnement' })).toBeVisible();
    await expect(page, 'memberships list opens the creation surface').toHaveURL(/\/dashboard\/memberships\/new/);
    expect(organizationOf(page.url()), 'creation stays scoped to the organization').toBe(organizationId);
  });

  await test.step('load choices for one site and confirm only its members are offered', async () => {
    const lookupRequests: unknown[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/dashboard/memberships/member-search') {
        lookupRequests.push(request.postDataJSON());
      }
    });
    await page.getByRole('combobox', { name: 'Site', exact: true }).selectOption({ label: primarySite.name });
    await expect(page, 'choice loading keeps the selected site').toHaveURL(new RegExp(`siteId=${primarySite.id}`));
    const picker = page.getByRole('combobox', { name: 'Membre actif' });
    await expect(picker).toBeVisible();
    expect(lookupRequests, 'mounting the member picker does not request options').toEqual([]);
    await page.getByRole('button', { name: 'Afficher les membres' }).click();
    await expect(page.getByRole('option', { name: new RegExp(memberName) })).toBeVisible();
    expect(lookupRequests).toEqual([{ organizationId, siteId: primarySite.id, query: '', offset: 0 }]);
    await expectNoMembershipMember(page, `Choice${stamp}`, otherMemberName, memberName);
  });

  await test.step('create the membership for the chosen member and plan', async () => {
    await chooseMembershipMember(page, `Choice${stamp}`, memberName);
    await page.getByLabel('Formule', { exact: true }).selectOption({ label: `${planName} · 120,00 MAD` });
    await page.getByLabel('Date de début', { exact: true }).fill(startDate);
    await expect(page.getByTestId('membership-preview')).toContainText(endDate.split('-').reverse().join('/'));
    await choosePayment(page, 'Non payé');
    await page.getByRole('button', { name: 'Enregistrer non payé · 120,00 MAD', exact: true }).click();
    await page.getByRole('dialog', { name: 'Abonnement créé' }).getByRole('link', { name: 'Voir l’abonnement' }).click();
    await expect(page, 'creation lands on the membership detail page').toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/, { timeout: 30_000 });
  });

  await test.step('confirm the detail names the intended member and plan and the stored row matches', async () => {
    expect(organizationOf(page.url()), 'membership detail stays scoped to the organization').toBe(organizationId);
    const membershipId = new URL(page.url()).pathname.split('/').pop() ?? '';
    await expect(page.getByRole('heading', { name: 'Détails de l’abonnement', exact: true }), 'membership detail heading is shown').toBeVisible();
    const memberLink = page.getByRole('link', { name: memberName, exact: true });
    await expect(memberLink, 'detail links the chosen member').toHaveAttribute('href', `/dashboard/members/${memberId}?organization=${organizationId}`);
    const planLink = page.getByRole('link', { name: planName, exact: true });
    await expect(planLink, 'detail links the chosen plan').toHaveAttribute('href', `/dashboard/plans/${planId}?organization=${organizationId}`);
    await expect(page.getByText(otherMemberName, { exact: true }), 'unchosen member is absent from the detail').toHaveCount(0);
    await expect(page.getByText(otherPlanName, { exact: true }), 'unchosen plan is absent from the detail').toHaveCount(0);
    const rows = acceptance.harness.queryRows(`SELECT id::text AS id, customer_id::text AS customer_id, membership_plan_id::text AS membership_plan_id, start_date::text AS start_date, end_date::text AS end_date, status::text AS status FROM app.memberships WHERE organization_id = '${organizationId}' AND customer_id = '${memberId}'`);
    expect(rows, 'exactly one membership row is stored for the chosen member').toHaveLength(1);
    expect(columnText(rows[0], 'id'), 'stored row matches the detail page').toBe(membershipId);
    expect(columnText(rows[0], 'membership_plan_id'), 'stored row references the chosen plan').toBe(planId);
    expect(columnText(rows[0], 'start_date'), 'stored row keeps the chosen start date').toBe(startDate);
    expect(columnText(rows[0], 'end_date'), 'stored row keeps the chosen end date').toBe(endDate);
    expect(columnText(rows[0], 'status'), 'stored row keeps the recorded status').toBe('active');
    const otherRows = acceptance.harness.queryRows(`SELECT id::text AS id FROM app.memberships WHERE organization_id = '${organizationId}' AND customer_id = '${otherMemberId}'`);
    expect(otherRows, 'no membership row is stored for the unchosen member').toHaveLength(0);
  });
});

test('editing recorded status and dates persists on details and history after refresh (regression: edit silently dropped or history stale)', async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const organizationId = owner.organizationId;
  const site = JOURNEY_SITES.primary;
  const stamp = randomUUID();
  const memberId = randomUUID();
  const planId = randomUUID();
  const membershipId = randomUUID();
  const planName = `Edit Plan ${stamp}`;
  const startDate = dayOffset(-30);
  const endDate = dayOffset(300);
  const updatedEndDate = dayOffset(330);

  await test.step('arrange a membership and sign in', async () => {
    acceptance.harness.adminSql(`
      INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
        VALUES ('${memberId}', '${organizationId}', '${site.id}', 'Edit${stamp}', 'Persist', 'active');
      INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
        VALUES ('${planId}', '${organizationId}', '${planName}', 1, 200.00);
      INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
        VALUES ('${membershipId}', '${organizationId}', '${site.id}', '${memberId}', '${planId}', '${startDate}', '${endDate}', 'active');
    `);
    await signIn(page, owner);
  });

  await test.step('change recorded status and end date', async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/${membershipId}?organization=${encodeURIComponent(organizationId)}`);
    await expect(page.getByText('Statut enregistré : Actif.', { exact: true }), 'detail starts with the arranged recorded status').toBeVisible();
    await page.getByRole('link', { name: 'Modifier l’abonnement', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Modifier l’abonnement' })).toBeVisible();
    await expect(page, 'edit surface opens for the arranged membership').toHaveURL(new RegExp(`/dashboard/memberships/${membershipId}/edit`));
    await page.getByLabel('Statut enregistré', { exact: true }).selectOption('suspended');
    await page.getByLabel('Date de fin', { exact: true }).fill(updatedEndDate);
    await page.getByRole('button', { name: 'Enregistrer l’abonnement', exact: true }).click();
    await expect(page, 'save returns to the membership detail page').toHaveURL(new RegExp(`/dashboard/memberships/${membershipId}(\\?|$)`), { timeout: 30_000 });
  });

  await test.step('confirm the persisted detail, reload and member history', async () => {
    await expect(page.getByText('Statut enregistré : Suspendu.', { exact: true }), 'detail shows the edited recorded status').toBeVisible();
    const displayUpdatedEndDate = updatedEndDate.split('-').reverse().join('/');
    await expect(page.getByText(displayUpdatedEndDate, { exact: true }), 'detail shows the edited end date').toBeVisible();
    await page.reload();
    await expect(page.getByText('Statut enregistré : Suspendu.', { exact: true }), 'edited recorded status persists across reload').toBeVisible();
    await expect(page.getByText(displayUpdatedEndDate, { exact: true }), 'edited end date persists across reload').toBeVisible();
    const rows = acceptance.harness.queryRows(`SELECT status::text AS status, end_date::text AS end_date, membership_plan_id::text AS membership_plan_id, customer_id::text AS customer_id FROM app.memberships WHERE id = '${membershipId}'`);
    expect(rows, 'the arranged membership row still exists once').toHaveLength(1);
    expect(columnText(rows[0], 'status'), 'stored row keeps the edited recorded status').toBe('suspended');
    expect(columnText(rows[0], 'end_date'), 'stored row keeps the edited end date').toBe(updatedEndDate);
    expect(columnText(rows[0], 'membership_plan_id'), 'edit keeps the arranged plan').toBe(planId);
    expect(columnText(rows[0], 'customer_id'), 'edit keeps the arranged member').toBe(memberId);
    await page.goto(`${LOCAL_WEB_URL}/dashboard/members/${memberId}?organization=${encodeURIComponent(organizationId)}`);
    const historyLink = page.getByRole('link', { name: `Voir l’abonnement : ${planName}, ${startDate.split('-').reverse().join('/')}`, exact: true });
    await expect(historyLink, 'member history still links the edited membership').toBeVisible();
    await expect(historyLink, 'member history link stays in scope').toHaveAttribute('href', `/dashboard/memberships/${membershipId}?organization=${organizationId}`);
    await expect(page.getByRole('main').getByText(`${startDate.split('-').reverse().join('/')} – ${displayUpdatedEndDate} · Suspendu`, { exact: true }), 'member history reflects the edited dates and status').toBeVisible();
  });
});

test('cancelling an edit and leaving creation preserves the existing membership (regression: cancelled navigation writes unintended memberships)', async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const organizationId = owner.organizationId;
  const site = JOURNEY_SITES.primary;
  const stamp = randomUUID();
  const memberId = randomUUID();
  const planId = randomUUID();
  const membershipId = randomUUID();
  const memberName = `Cancel${stamp} Keep`;
  const planName = `Cancel Plan ${stamp}`;
  const startDate = dayOffset(-30);
  const endDate = dayOffset(300);
  const membershipQuery = `SELECT id::text AS id, status::text AS status, start_date::text AS start_date, end_date::text AS end_date, customer_id::text AS customer_id, membership_plan_id::text AS membership_plan_id FROM app.memberships WHERE organization_id = '${organizationId}' AND customer_id = '${memberId}' ORDER BY id`;

  const before = await test.step('arrange a membership and observe it before editing', async () => {
    acceptance.harness.adminSql(`
      INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
        VALUES ('${memberId}', '${organizationId}', '${site.id}', 'Cancel${stamp}', 'Keep', 'active');
      INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
        VALUES ('${planId}', '${organizationId}', '${planName}', 1, 200.00);
      INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
        VALUES ('${membershipId}', '${organizationId}', '${site.id}', '${memberId}', '${planId}', '${startDate}', '${endDate}', 'active');
    `);
    await signIn(page, owner);
    const rows = acceptance.harness.queryRows(membershipQuery);
    expect(rows, 'the arranged membership exists before editing').toHaveLength(1);
    return rows;
  });

  await test.step('discard an edit through Cancel without saving', async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/${membershipId}/edit?organization=${encodeURIComponent(organizationId)}`);
    await page.getByLabel('Statut enregistré', { exact: true }).selectOption('cancelled');
    await page.getByLabel('Date de fin', { exact: true }).fill(dayOffset(10));
    await page.getByRole('link', { name: 'Annuler', exact: true }).click();
    await page.getByRole('button', { name: 'Abandonner', exact: true }).click();
    await expect(page, 'Cancel returns to the membership detail page').toHaveURL(new RegExp(`/dashboard/memberships/${membershipId}(\\?|$)`));
  });

  await test.step('confirm the existing membership is unchanged', async () => {
    await expect(page.getByText('Statut enregistré : Actif.', { exact: true }), 'cancelled edit leaves the recorded status').toBeVisible();
    await expect(page.getByText(endDate.split('-').reverse().join('/'), { exact: true }), 'cancelled edit leaves the end date').toBeVisible();
    const rows = acceptance.harness.queryRows(membershipQuery);
    expect(rows, 'cancelled edit preserves the observed membership').toEqual(before);
    expect(rows, 'cancelled edit stores no additional row').toHaveLength(1);
    expect(columnText(rows[0], 'status'), 'cancelled edit preserves the recorded status').toBe('active');
    expect(columnText(rows[0], 'start_date'), 'cancelled edit preserves the start date').toBe(startDate);
    expect(columnText(rows[0], 'end_date'), 'cancelled edit preserves the end date').toBe(endDate);
  });

  await test.step('leave creation through Back to memberships without submitting', async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/new?organization=${encodeURIComponent(organizationId)}`);
    await page.getByRole('combobox', { name: 'Site', exact: true }).selectOption({ label: site.name });
    await chooseMembershipMember(page, `Cancel${stamp}`, memberName);
    await page.getByLabel('Formule', { exact: true }).selectOption({ label: `${planName} · 200,00 MAD` });
    await page.getByLabel('Date de début', { exact: true }).fill(startDate);
    await choosePayment(page, 'Non payé');
    await page.getByRole('link', { name: 'Retour aux abonnements', exact: true }).click();
    await page.getByRole('button', { name: 'Abandonner', exact: true }).click();
    await expect(page, 'back navigation returns to the memberships list').toHaveURL(/\/dashboard\/memberships\?/);
  });

  await test.step('confirm no additional membership was written', async () => {
    const rows = acceptance.harness.queryRows(membershipQuery);
    expect(rows, 'abandoned creation preserves the observed membership').toEqual(before);
    expect(rows, 'abandoned creation stores no additional row').toHaveLength(1);
    expect(columnText(rows[0], 'id'), 'the only row is the arranged membership').toBe(membershipId);
  });
});
