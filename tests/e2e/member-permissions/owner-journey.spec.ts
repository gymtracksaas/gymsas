import { randomUUID } from 'node:crypto';
import { noCustomActionsTest as test, expect } from './journey-fixtures.ts';
import { addMemberControl, signIn } from './browser-steps.ts';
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

test('legacy Owner completes plan, member and membership creation with rollout disabled (regression: Owner writes gated behind custom-role flags)', async ({ page, acceptance }) => {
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
  const startDate = dayOffset(-30);
  const endDate = dayOffset(300);

  await test.step('sign in as the seeded active Owner', async () => {
    await signIn(page, owner);
  });

  await test.step('create a plan priced at 300.00', async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/plans?organization=${encodeURIComponent(organizationId)}&q=retained`);
    const addPlan = page.getByRole('link', { name: 'Add plan', exact: true });
    await addPlan.click();
    const dialog = page.getByRole('dialog', { name: 'Add plan' });
    await expect(dialog).toBeVisible();
    await expect(page.getByText('No matching plans')).toBeVisible();
    await dialog.getByRole('link', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel('Search plans')).toHaveValue('retained');
    await addPlan.click();
    await expect(dialog).toBeVisible();
    await page.getByLabel('Plan name', { exact: true }).fill(planName);
    await page.getByLabel('Price', { exact: true }).fill('300.00');
    await page.getByRole('button', { name: 'Create plan', exact: true }).click();
    await expect(page, 'plan creation returns to the plans list of the same gym').toHaveURL(
      ({ pathname, searchParams }) => pathname === '/dashboard/plans' && searchParams.get('organization') === organizationId,
      { timeout: 30_000 },
    );
    const confirmation = page.getByRole('status').filter({ hasText: 'Plan created:' });
    await expect(confirmation, 'plans list confirms the created plan by name').toHaveText(`Plan created: ${planName}`);
    await expect(confirmation, 'focus moves to the confirmation banner').toBeFocused();
    await expect(page, 'created query parameter is removed from the address bar').toHaveURL(
      ({ pathname, searchParams }) => pathname === '/dashboard/plans' && searchParams.get('organization') === organizationId && !searchParams.has('created'),
    );
    await expect(page.getByLabel('Search plans'), 'returning after creation clears previous filters').toHaveValue('');
    const createdRow = page.locator('li', { hasText: planName }).first();
    await expect(createdRow, 'new plan is visible in the list even after a prior search').toBeVisible();
    await expect(createdRow, 'list row shows the saved price and currency').toContainText('300.00 MAD');
    await page.goBack();
    await expect(page.getByRole('dialog', { name: 'Add plan' }), 'browser Back never reopens the finished form').toHaveCount(0);
    await page.goto(`${LOCAL_WEB_URL}/dashboard/plans?organization=${encodeURIComponent(organizationId)}`);
    await expect(page.getByRole('status').filter({ hasText: 'Plan created:' }), 'reloading the plans list does not repeat the confirmation').toHaveCount(0);
  });

  let planId = '';
  await test.step('confirm the saved plan detail and its organization scope', async () => {
    const createdRow = page.locator('li', { hasText: planName }).first();
    await createdRow.getByRole('link', { name: 'View plan', exact: true }).click();
    await expect(page, 'opening View plan lands on the plan detail page').toHaveURL(/\/dashboard\/plans\/[0-9a-f-]{36}/, { timeout: 30_000 });
    expect(organizationOf(page.url()), 'plan detail stays scoped to the Owner organization').toBe(organizationId);
    planId = recordId(page.url());
    await expect(page.getByRole('heading', { name: planName, exact: true }), 'detail heading shows the created plan name').toBeVisible();
    await expect(page.getByText('300.00 MAD'), 'detail shows the saved price and currency').toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: planName, exact: true }), 'plan name persists across reload').toBeVisible();
    await expect(page.getByText('300.00 MAD'), 'plan price persists across reload').toBeVisible();
  });

  let memberId = '';
  await test.step('add a member through the Add member dialog', async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/members?organization=${encodeURIComponent(organizationId)}`);
    await addMemberControl(page).click();
    const dialog = page.getByRole('dialog', { name: 'Add member' });
    await dialog.getByLabel('Site', { exact: true }).selectOption({ label: siteName });
    await dialog.getByLabel('First name', { exact: true }).fill(memberFirstName);
    await dialog.getByLabel('Last name', { exact: true }).fill(memberLastName);
    const phoneInput = dialog.getByLabel('Phone', { exact: true });
    const emailInput = dialog.getByLabel('Email', { exact: true });
    const submit = dialog.getByRole('button', { name: 'Create member', exact: true });
    await phoneInput.fill('06123');
    await emailInput.fill(`owner-${stamp}@EXAMPLE.TEST`);
    await submit.click();
    const error = dialog.getByRole('alert');
    await expect(error).toContainText('Moroccan phone');
    await expect(error).toBeFocused();
    await expect(phoneInput).toHaveValue('06123');
    expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE first_name = '${memberFirstName}'`)).toEqual([]);
    await phoneInput.fill('06 12 34 56 78');
    await emailInput.fill('synthetic@localserver');
    await submit.click();
    await expect(error).toContainText('valid email');
    await expect(error).toBeFocused();
    await expect(phoneInput).toHaveValue('06 12 34 56 78');
    await expect(emailInput).toHaveValue('synthetic@localserver');
    expect(acceptance.harness.queryRows(`SELECT id FROM app.customers WHERE first_name = '${memberFirstName}'`)).toEqual([]);
    await emailInput.fill(`owner-${stamp}@EXAMPLE.TEST`);
    await submit.click();
    await expect(page, 'member creation lands on the new member detail page').toHaveURL(/\/dashboard\/members\/[0-9a-f-]{36}/, { timeout: 30_000 });
    expect(organizationOf(page.url()), 'member detail stays scoped to the Owner organization').toBe(organizationId);
    memberId = recordId(page.url());
    await expect(page.getByRole('heading', { name: memberName, exact: true }), 'detail heading shows the created member').toBeVisible();
    await page.reload();
    await expect(page.getByText(phone, { exact: true })).toBeVisible();
    await expect(page.getByText(email, { exact: true })).toBeVisible();
    expect(acceptance.harness.queryRows(`SELECT id::text, phone, email FROM app.customers WHERE organization_id = '${organizationId}' AND first_name = '${memberFirstName}'`)).toEqual([{ id: memberId, phone, email }]);
  });

  let membershipId = '';
  await test.step('create a membership from the saved member with the new plan', async () => {
    await page.getByRole('link', { name: 'Create membership', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Create membership' })).toBeVisible();
    await expect(page, 'member action opens prefilled membership creation').toHaveURL(new RegExp(`/dashboard/memberships/new\\?.*memberId=${memberId}`));
    expect(organizationOf(page.url()), 'prefilled creation stays scoped to the Owner organization').toBe(organizationId);
    await expect(page.getByText(`Create a membership for ${memberName}.`), 'prefilled creation names the saved member').toBeVisible();
    await page.getByLabel('Plan', { exact: true }).selectOption({ label: `${planName} · 300.00 MAD` });
    await page.getByLabel('Start date', { exact: true }).fill(startDate);
    await page.getByLabel('End date', { exact: true }).fill(endDate);
    await page.getByLabel('Recorded status', { exact: true }).selectOption('active');
    await page.getByRole('button', { name: 'Create membership', exact: true }).click();
    await expect(page, 'membership creation lands on the membership detail page').toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/, { timeout: 30_000 });
    membershipId = recordId(page.url());
    expect(acceptance.harness.queryRows(`SELECT id::text, customer_id::text, membership_plan_id::text FROM app.memberships WHERE organization_id = '${organizationId}' AND customer_id = '${memberId}'`)).toEqual([{ id: membershipId, customer_id: memberId, membership_plan_id: planId }]);
  });

  await test.step('confirm Membership details links, scope, dates and validity', async () => {
    expect(organizationOf(page.url()), 'membership detail stays scoped to the Owner organization').toBe(organizationId);
    await expect(page.getByRole('heading', { name: 'Membership details', exact: true }), 'membership detail heading is shown').toBeVisible();
    const memberLink = page.getByRole('link', { name: memberName, exact: true });
    await expect(memberLink, 'detail links the saved member').toHaveAttribute('href', `/dashboard/members/${memberId}?organization=${organizationId}`);
    const planLink = page.getByRole('link', { name: planName, exact: true });
    await expect(planLink, 'detail links the new plan').toHaveAttribute('href', `/dashboard/plans/${planId}?organization=${organizationId}`);
    const siteDetail = page.locator('dl > div').filter({ has: page.getByText('Site', { exact: true }) }).locator('dd');
    await expect(siteDetail, 'detail shows the member site').toHaveText(siteName);
    const validity = page.locator('dl > div').filter({ has: page.getByText('Current status', { exact: true }) }).locator('dd');
    await expect(validity.getByText('Active', { exact: true }), 'current validity is active within the chosen dates').toBeVisible();
    await expect(validity, 'validity explains the organization timezone and inclusive end date').toContainText('Africa/Casablanca. The end date is included.');
    await expect(page.getByText(startDate.split('-').reverse().join('/'), { exact: true }), 'detail shows the chosen start date').toBeVisible();
    await expect(page.getByText(endDate.split('-').reverse().join('/'), { exact: true }), 'detail shows the chosen end date').toBeVisible();
    await expect(page.getByText('Recorded status: Active.', { exact: true }), 'detail shows the recorded status').toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Membership details', exact: true }), 'membership detail persists across reload').toBeVisible();
    await expect(validity.getByText('Active', { exact: true }), 'current validity persists across reload').toBeVisible();
    await expect(page.getByText('Recorded status: Active.', { exact: true }), 'recorded status persists across reload').toBeVisible();
  });

  await test.step('confirm the member history shows the same membership', async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/members/${memberId}?organization=${encodeURIComponent(organizationId)}`);
    await expect(page.getByRole('heading', { name: memberName, exact: true }), 'member detail still shows the saved member').toBeVisible();
    const historyLink = page.getByRole('link', { name: `View membership: ${planName}, ${startDate}`, exact: true });
    await expect(historyLink, 'member history links the created membership').toBeVisible();
    await expect(historyLink, 'member history link targets the created membership in scope').toHaveAttribute('href', `/dashboard/memberships/${membershipId}?organization=${organizationId}`);
    const [stored] = acceptance.harness.queryRows(`SELECT member_number::text AS number FROM app.customers WHERE id = '${memberId}'`);
    const memberNumber = `GT-${String(stored?.number).padStart(6, '0')}`;
    await expect(page.getByRole('main').getByText(memberNumber, { exact: true }), 'member detail shows the stored number').toBeVisible();
    await page.getByRole('button', { name: 'Renouveler', exact: true }).click();
    const renewal = page.getByRole('dialog', { name: 'Renouveler l’abonnement', exact: true });
    await expect(renewal.getByText(`${memberName} · ${memberNumber} · ${siteName}`, { exact: true }), 'renewal names the member and number').toBeVisible();
    await expect(renewal.getByText('Chargement…', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(renewal).toHaveCount(0);
  });
});
