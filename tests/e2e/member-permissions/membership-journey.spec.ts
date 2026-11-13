import { randomUUID } from 'node:crypto';
import { test, expect } from './journey-fixtures.ts';
import { signIn } from './browser-steps.ts';
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from './local-harness.ts';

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
  const startDate = dayOffset(-30);
  const endDate = dayOffset(300);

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
    await page.getByRole('link', { name: 'Add membership', exact: true }).click();
    await expect(page, 'memberships list opens the creation surface').toHaveURL(/\/dashboard\/memberships\/new/);
    expect(organizationOf(page.url()), 'creation stays scoped to the organization').toBe(organizationId);
  });

  await test.step('load choices for one site and confirm only its members are offered', async () => {
    await page.getByLabel('Site', { exact: true }).selectOption({ label: primarySite.name });
    await page.getByRole('button', { name: 'Load choices', exact: true }).click();
    await expect(page, 'choice loading keeps the selected site').toHaveURL(new RegExp(`siteId=${primarySite.id}`));
    const memberSelect = page.getByLabel('Active member', { exact: true });
    await expect(memberSelect.locator('option', { hasText: memberName }), 'chosen site member is offered').toHaveCount(1);
    await expect(memberSelect.locator('option', { hasText: otherMemberName }), 'other site member is not offered').toHaveCount(0);
  });

  await test.step('create the membership for the chosen member and plan', async () => {
    await page.getByLabel('Active member', { exact: true }).selectOption({ label: `${memberName} · ${primarySite.name}` });
    await page.getByLabel('Plan', { exact: true }).selectOption({ label: `${planName} · 120.00 MAD` });
    await page.getByLabel('Start date', { exact: true }).fill(startDate);
    await page.getByLabel('End date', { exact: true }).fill(endDate);
    await page.getByLabel('Recorded status', { exact: true }).selectOption('active');
    await page.getByRole('button', { name: 'Create membership', exact: true }).click();
    await expect(page, 'creation lands on the membership detail page').toHaveURL(/\/dashboard\/memberships\/[0-9a-f-]{36}/, { timeout: 30_000 });
  });

  await test.step('confirm the detail names the intended member and plan and the stored row matches', async () => {
    expect(organizationOf(page.url()), 'membership detail stays scoped to the organization').toBe(organizationId);
    const membershipId = new URL(page.url()).pathname.split('/').pop() ?? '';
    await expect(page.getByRole('heading', { name: 'Membership details', exact: true }), 'membership detail heading is shown').toBeVisible();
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
  const memberName = `Edit${stamp} Persist`;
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
    await expect(page.getByText('Recorded status: Active.', { exact: true }), 'detail starts with the arranged recorded status').toBeVisible();
    await page.getByRole('link', { name: 'Edit membership', exact: true }).click();
    await expect(page, 'edit surface opens for the arranged membership').toHaveURL(new RegExp(`/dashboard/memberships/${membershipId}/edit`));
    await page.getByLabel('Recorded status', { exact: true }).selectOption('suspended');
    await page.getByLabel('End date', { exact: true }).fill(updatedEndDate);
    await page.getByRole('button', { name: 'Save membership', exact: true }).click();
    await expect(page, 'save returns to the membership detail page').toHaveURL(new RegExp(`/dashboard/memberships/${membershipId}(\\?|$)`), { timeout: 30_000 });
  });

  await test.step('confirm the persisted detail, reload and member history', async () => {
    await expect(page.getByText('Recorded status: Suspended.', { exact: true }), 'detail shows the edited recorded status').toBeVisible();
    await expect(page.getByText(updatedEndDate, { exact: true }), 'detail shows the edited end date').toBeVisible();
    await page.reload();
    await expect(page.getByText('Recorded status: Suspended.', { exact: true }), 'edited recorded status persists across reload').toBeVisible();
    await expect(page.getByText(updatedEndDate, { exact: true }), 'edited end date persists across reload').toBeVisible();
    const rows = acceptance.harness.queryRows(`SELECT status::text AS status, end_date::text AS end_date, membership_plan_id::text AS membership_plan_id, customer_id::text AS customer_id FROM app.memberships WHERE id = '${membershipId}'`);
    expect(rows, 'the arranged membership row still exists once').toHaveLength(1);
    expect(columnText(rows[0], 'status'), 'stored row keeps the edited recorded status').toBe('suspended');
    expect(columnText(rows[0], 'end_date'), 'stored row keeps the edited end date').toBe(updatedEndDate);
    expect(columnText(rows[0], 'membership_plan_id'), 'edit keeps the arranged plan').toBe(planId);
    expect(columnText(rows[0], 'customer_id'), 'edit keeps the arranged member').toBe(memberId);
    await page.goto(`${LOCAL_WEB_URL}/dashboard/members/${memberId}?organization=${encodeURIComponent(organizationId)}`);
    const historyLink = page.getByRole('link', { name: `View membership: ${planName}, ${startDate}`, exact: true });
    await expect(historyLink, 'member history still links the edited membership').toBeVisible();
    await expect(historyLink, 'member history link stays in scope').toHaveAttribute('href', `/dashboard/memberships/${membershipId}?organization=${organizationId}`);
    await expect(page.getByText(`${startDate} – ${updatedEndDate} · Suspended`, { exact: true }), 'member history reflects the edited dates and status').toBeVisible();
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
    await page.getByLabel('Recorded status', { exact: true }).selectOption('cancelled');
    await page.getByLabel('End date', { exact: true }).fill(dayOffset(10));
    await page.getByRole('link', { name: 'Cancel', exact: true }).click();
    await expect(page, 'Cancel returns to the membership detail page').toHaveURL(new RegExp(`/dashboard/memberships/${membershipId}(\\?|$)`));
  });

  await test.step('confirm the existing membership is unchanged', async () => {
    await expect(page.getByText('Recorded status: Active.', { exact: true }), 'cancelled edit leaves the recorded status').toBeVisible();
    await expect(page.getByText(endDate, { exact: true }), 'cancelled edit leaves the end date').toBeVisible();
    const rows = acceptance.harness.queryRows(membershipQuery);
    expect(rows, 'cancelled edit preserves the observed membership').toEqual(before);
    expect(rows, 'cancelled edit stores no additional row').toHaveLength(1);
    expect(columnText(rows[0], 'status'), 'cancelled edit preserves the recorded status').toBe('active');
    expect(columnText(rows[0], 'start_date'), 'cancelled edit preserves the start date').toBe(startDate);
    expect(columnText(rows[0], 'end_date'), 'cancelled edit preserves the end date').toBe(endDate);
  });

  await test.step('leave creation through Back to memberships without submitting', async () => {
    await page.goto(`${LOCAL_WEB_URL}/dashboard/memberships/new?organization=${encodeURIComponent(organizationId)}`);
    await page.getByLabel('Site', { exact: true }).selectOption({ label: site.name });
    await page.getByRole('button', { name: 'Load choices', exact: true }).click();
    await expect(page.getByLabel('Active member', { exact: true }).locator('option', { hasText: memberName }), 'member choice loads before leaving').toHaveCount(1);
    await page.getByLabel('Active member', { exact: true }).selectOption({ label: `${memberName} · ${site.name}` });
    await page.getByLabel('Plan', { exact: true }).selectOption({ label: `${planName} · 200.00 MAD` });
    await page.getByLabel('Start date', { exact: true }).fill(startDate);
    await page.getByLabel('End date', { exact: true }).fill(endDate);
    await page.getByRole('link', { name: 'Back to memberships', exact: true }).click();
    await expect(page, 'back navigation returns to the memberships list').toHaveURL(/\/dashboard\/memberships\?/);
  });

  await test.step('confirm no additional membership was written', async () => {
    const rows = acceptance.harness.queryRows(membershipQuery);
    expect(rows, 'abandoned creation preserves the observed membership').toEqual(before);
    expect(rows, 'abandoned creation stores no additional row').toHaveLength(1);
    expect(columnText(rows[0], 'id'), 'the only row is the arranged membership').toBe(membershipId);
  });
});
