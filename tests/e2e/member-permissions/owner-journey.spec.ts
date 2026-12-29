import { randomUUID } from 'node:crypto';
import { noCustomActionsTest as test, expect } from './journey-fixtures.ts';
import { captureProofScreenshot } from '../proof-screenshot.ts';
import { addMemberControl, choosePayment, oneMonthEnd, signIn } from './browser-steps.ts';
import { JOURNEY_FIXTURES, LOCAL_WEB_URL } from './local-harness.ts';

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

function recordId(pageUrl: string): string {
  const segment = new URL(pageUrl).pathname.split('/').pop() ?? '';
  expect(segment, 'detail URL carries the created record id').toMatch(/^[0-9a-f-]{36}$/i);
  return segment;
}

test('legacy Owner completes plan, member and membership creation with rollout disabled (regression: Owner writes gated behind custom-role flags)', async ({ page, acceptance }, testInfo) => {
  const owner = JOURNEY_FIXTURES.owner;
  const organizationId = owner.organizationId;
  const siteName = owner.siteName;
  const stamp = randomUUID();
  const planName = `Owner Journey Plan ${stamp}`;
  const memberFirstName = `Owner${stamp}`;
  const memberLastName = 'Journey';
  const phone = '+212612345678';
  const email = `owner-${stamp}@example.test`;
  const memberName = `${memberFirstName} ${memberLastName}`;
  const startDate = dayOffset(-10);
  const endDate = oneMonthEnd(startDate);

  await test.step('sign in as the seeded active Owner', async () => {
    await signIn(page, owner);
  });

  await test.step('create a plan priced at 300.00', async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/plans?organization=${encodeURIComponent(organizationId)}&q=retained`);
    const addPlan = page.getByRole('link', { name: 'Ajouter une formule', exact: true });
    await addPlan.click();
    const dialog = page.getByRole('dialog', { name: 'Ajouter une formule' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Nom de la formule')).toBeFocused();
    await expect(page.getByText('Aucune formule ne correspond')).toBeVisible();
    await dialog.getByRole('link', { name: 'Annuler', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel('Rechercher des formules')).toHaveValue('retained');
    await addPlan.click();
    await expect(dialog).toBeVisible();
    await page.getByLabel('Nom de la formule', { exact: true }).fill(planName);
    await page.getByLabel('Prix', { exact: true }).fill('300.00');
    await page.getByRole('button', { name: 'Ajouter la formule', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Formule ajoutée' });
    await expect(confirmation.getByRole('heading')).toBeFocused();
    await captureProofScreenshot(page, testInfo, 'plan-created', { fullPage: false });
    await expect(confirmation.getByRole('link', { name: 'Voir la formule' })).toHaveAttribute('href', /\/dashboard\/plans\/[0-9a-f-]{36}/);
    await confirmation.getByRole('button', { name: 'Ajouter une autre formule' }).click();
    await expect(dialog.getByLabel('Nom de la formule')).toBeFocused();
    await expect(dialog.getByLabel('Nom de la formule')).toHaveValue('');
    await dialog.getByRole('link', { name: 'Annuler' }).click();
    await expect(page.getByLabel('Rechercher des formules')).toHaveValue('retained');
    await expect(addPlan).toBeFocused();
    await page.goto(`${LOCAL_WEB_URL}/dashboard/plans?organization=${encodeURIComponent(organizationId)}`);
    const createdRow = page.locator('li', { hasText: planName }).first();
    await expect(createdRow, 'new plan is visible in the list even after a prior search').toBeVisible();
    await expect(createdRow, 'list row shows the saved price and currency').toContainText('300,00 MAD');
    await page.goBack();
    await expect(page.getByRole('dialog', { name: 'Ajouter une formule' }), 'browser Back never reopens the finished form').toHaveCount(0);
    await page.goto(`${LOCAL_WEB_URL}/dashboard/plans?organization=${encodeURIComponent(organizationId)}`);
    await expect(page.getByRole('status').filter({ hasText: 'Formule créée :' }), 'reloading the plans list does not repeat the confirmation').toHaveCount(0);
  });

  let planId = '';
  await test.step('confirm the saved plan detail and its organization scope', async () => {
    const createdRow = page.locator('li', { hasText: planName }).first();
    await createdRow.getByRole('link', { name: 'Voir la formule', exact: true }).click();
    await expect(page, 'opening View plan lands on the plan detail page').toHaveURL(/\/dashboard\/plans\/[0-9a-f-]{36}/, { timeout: 30_000 });
    expect(organizationOf(page.url()), 'plan detail stays scoped to the Owner organization').toBe(organizationId);
    planId = recordId(page.url());
    await expect(page.getByRole('heading', { name: planName, exact: true }), 'detail heading shows the created plan name').toBeVisible();
    await expect(page.getByText('300,00 MAD'), 'detail shows the saved price and currency').toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: planName, exact: true }), 'plan name persists across reload').toBeVisible();
    await expect(page.getByText('300,00 MAD'), 'plan price persists across reload').toBeVisible();
  });

  let memberId = '';
  await test.step('add a member through the Add member dialog', async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/members?organization=${encodeURIComponent(organizationId)}`);
    await addMemberControl(page).click();
    const dialog = page.getByRole('dialog', { name: 'Ajouter un membre' });
    await dialog.getByLabel('Site', { exact: true }).selectOption({ label: siteName });
    await dialog.getByLabel('Nom complet', { exact: true }).fill(memberName);
    const phoneInput = dialog.getByLabel('Téléphone', { exact: true });
    const emailInput = dialog.getByLabel('E-mail', { exact: true });
    const submit = dialog.getByRole('button', { name: 'Ajouter le membre', exact: true });
    await phoneInput.fill('06123');
    await emailInput.fill(`owner-${stamp}@EXAMPLE.TEST`);
    await submit.click();
    const error = dialog.getByRole('alert');
    await expect(error).toContainText('numéro marocain');
    await expect(error).toBeFocused();
    await expect(phoneInput).toHaveValue('06123');
    expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE full_name = '${memberName}'`)).toEqual([]);
    await phoneInput.fill('06 12 34 56 78');
    await emailInput.fill('synthetic@localserver');
    await submit.click();
    await expect(error).toContainText('adresse e-mail valide');
    await expect(error).toBeFocused();
    await expect(phoneInput).toHaveValue('06 12 34 56 78');
    await expect(emailInput).toHaveValue('synthetic@localserver');
    expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE full_name = '${memberName}'`)).toEqual([]);
    await emailInput.fill(`owner-${stamp}@EXAMPLE.TEST`);
    await submit.click();
    await page.getByRole('dialog', { name: 'Membre ajouté' }).getByRole('link', { name: 'Voir le membre' }).click();
    await expect(page, 'member creation lands on the new member detail page').toHaveURL(/\/dashboard\/members\/[0-9a-f-]{36}/, { timeout: 30_000 });
    expect(organizationOf(page.url()), 'member detail stays scoped to the Owner organization').toBe(organizationId);
    memberId = recordId(page.url());
    await expect(page.getByRole('heading', { name: memberName, exact: true }), 'detail heading shows the created member').toBeVisible();
    await page.reload();
    await expect(page.getByText(phone, { exact: true })).toBeVisible();
    await expect(page.getByText(email, { exact: true })).toBeVisible();
    expect(acceptance.harness.queryRows(`SELECT id::text, phone, email FROM app.customers WHERE organization_id = '${organizationId}' AND full_name = '${memberName}'`)).toEqual([{ id: memberId, phone, email }]);
  });

  let membershipId = '';
  await test.step('create a membership from the saved member with the new plan', async () => {
    await page.getByRole('link', { name: 'Créer un abonnement', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Créer un abonnement' })).toBeVisible();
    await expect(page, 'member action opens prefilled membership creation').toHaveURL(new RegExp(`/dashboard/memberships/new\\?.*memberId=${memberId}`));
    expect(organizationOf(page.url()), 'prefilled creation stays scoped to the Owner organization').toBe(organizationId);
    await expect(page.getByText(`Créez un abonnement pour ${memberName}.`), 'prefilled creation names the saved member').toBeVisible();
    await page.getByLabel('Formule', { exact: true }).selectOption({ label: `${planName} · 300,00 MAD` });
    await page.getByLabel('Date de début', { exact: true }).fill(startDate);
    await choosePayment(page, 'Encaisser');
    await page.getByRole('button', { name: 'Encaisser · 300,00 MAD', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Abonnement créé' });
    await expect(confirmation.getByRole('link', { name: 'Voir l’abonnement' })).toHaveAttribute('href', /\/dashboard\/memberships\/[0-9a-f-]{36}/);
    await confirmation.getByRole('button', { name: 'Fermer', exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(page, 'closing the confirmation returns to the member').toHaveURL(new RegExp(`/dashboard/members/${memberId}`));
    await page.getByRole('link', { name: `Voir l’abonnement : ${planName}, ${startDate.split('-').reverse().join('/')}`, exact: true }).click();
    await expect(page, 'membership creation lands on the membership detail page').toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/, { timeout: 30_000 });
    membershipId = recordId(page.url());
    expect(acceptance.harness.queryRows(`SELECT id::text, customer_id::text, membership_plan_id::text FROM app.memberships WHERE organization_id = '${organizationId}' AND customer_id = '${memberId}'`)).toEqual([{ id: membershipId, customer_id: memberId, membership_plan_id: planId }]);
  });

  await test.step('confirm Membership details links, scope, dates and validity', async () => {
    expect(organizationOf(page.url()), 'membership detail stays scoped to the Owner organization').toBe(organizationId);
    await expect(page.getByRole('heading', { name: 'Détails de l’abonnement', exact: true }), 'membership detail heading is shown').toBeVisible();
    const memberLink = page.getByRole('link', { name: memberName, exact: true });
    await expect(memberLink, 'detail links the saved member').toHaveAttribute('href', `/dashboard/members/${memberId}?organization=${organizationId}`);
    const planLink = page.getByRole('link', { name: planName, exact: true });
    await expect(planLink, 'detail links the new plan').toHaveAttribute('href', `/dashboard/plans/${planId}?organization=${organizationId}`);
    const siteDetail = page.locator('dl > div').filter({ has: page.getByText('Site', { exact: true }) }).locator('dd');
    await expect(siteDetail, 'detail shows the member site').toHaveText(siteName);
    const validity = page.locator('dl > div').filter({ has: page.getByText('Statut actuel', { exact: true }) }).locator('dd');
    await expect(validity.getByText('Actif', { exact: true }), 'current validity is active within the chosen dates').toBeVisible();
    await expect(validity, 'validity explains the organization timezone and inclusive end date').toContainText('Africa/Casablanca. La date de fin est incluse.');
    await expect(page.locator('dl').getByText(startDate.split('-').reverse().join('/'), { exact: true }), 'detail shows the chosen start date').toBeVisible();
    await expect(page.locator('dl').getByText(endDate.split('-').reverse().join('/'), { exact: true }), 'detail shows the chosen end date').toBeVisible();
    await expect(page.getByText('Statut enregistré : Actif.', { exact: true }), 'detail shows the recorded status').toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Détails de l’abonnement', exact: true }), 'membership detail persists across reload').toBeVisible();
    await expect(validity.getByText('Actif', { exact: true }), 'current validity persists across reload').toBeVisible();
    await expect(page.getByText('Statut enregistré : Actif.', { exact: true }), 'recorded status persists across reload').toBeVisible();
  });

  await test.step('confirm the member history shows the same membership', async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/members/${memberId}?organization=${encodeURIComponent(organizationId)}`);
    await expect(page.getByRole('heading', { name: memberName, exact: true }), 'member detail still shows the saved member').toBeVisible();
    const historyLink = page.getByRole('link', { name: `Voir l’abonnement : ${planName}, ${startDate.split('-').reverse().join('/')}`, exact: true });
    await expect(historyLink, 'member history links the created membership').toBeVisible();
    await expect(historyLink, 'member history link targets the created membership in scope').toHaveAttribute('href', `/dashboard/memberships/${membershipId}?organization=${organizationId}`);
    const [stored] = acceptance.harness.queryRows(`SELECT member_code::text AS code FROM app.customers WHERE id = '${memberId}'`);
    const memberCode = String(stored?.code);
    expect(memberCode, 'the database assigns a short code').toMatch(/^[1-9][0-9]{2,}$/);
    await expect(page.getByRole('main').getByText(memberCode, { exact: true }), 'member detail shows the stored code').toBeVisible();
    const summary = page.getByRole('region', { name: 'Abonnement et paiement', exact: true });
    await expect(summary, 'the profile says the membership is paid').toContainText('Payé');
    await summary.getByRole('button', { name: 'Renouveler', exact: true }).click();
    const renewal = page.getByRole('dialog', { name: 'Renouveler l’abonnement', exact: true });
    await expect(renewal.getByText(`${memberName} · ${memberCode} · ${siteName}`, { exact: true }), 'renewal names the member and code').toBeVisible();
    await expect(renewal.getByText('Chargement…', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(renewal).toHaveCount(0);
  });
});
