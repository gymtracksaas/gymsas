import { expect, test } from '@playwright/test';
import { signIn } from './browser-steps.ts';
import { LOCAL_API_URL, LOCAL_WEB_URL, MEMBER_FIXTURES, journeyTemplatePort, startMemberAcceptanceHarness, type MemberAcceptanceHarness } from './local-harness.ts';

const planId = '00000000-0000-4000-8000-000000000090';
const organization = MEMBER_FIXTURES.readOnly.organizationId;
const list = `${LOCAL_WEB_URL}/dashboard/plans?organization=${organization}`;
const detail = `${LOCAL_WEB_URL}/dashboard/plans/${planId}?organization=${organization}`;
let acceptance: MemberAcceptanceHarness;

for (const activated of [true, false]) {
  test.describe(`Plans with rollout ${activated ? 'enabled' : 'disabled'}`, () => {
    test.beforeAll(async () => {
      // quarantine: #109 existing multi-step journey timeout override
      test.setTimeout(300_000);
      // Keep the staff workspace available while disabling this exact action.
      acceptance = await startMemberAcceptanceHarness(activated ? ['plans.read'] : ['members.read'], { templatePort: journeyTemplatePort() });
      acceptance.harness.adminSql(`
        INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price)
          VALUES ('${planId}','${organization}','Integration monthly',1,250);
        INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
          SELECT custom_role_id,'plans.read' FROM app.staff_memberships
          WHERE auth_user_id IN ('${MEMBER_FIXTURES.readOnly.userId}','${MEMBER_FIXTURES.zeroSites.userId}');
      `);
    });
    test.afterAll(async () => { await acceptance?.stop(); });

    test('direct list/detail navigation follows the effective read grant', async ({ page }) => {
      await signIn(page, MEMBER_FIXTURES.readOnly);
      await page.goto(list);
      if (activated) {
        await expect(page.getByRole('link', { name: 'View plan' })).toBeVisible();
        await page.goto(detail);
        await expect(page.getByRole('heading', { name: 'Integration monthly' })).toBeVisible();
      } else {
        await expect(page.getByText('Your role does not include permission to view membership plans.')).toBeVisible();
        await page.goto(detail);
        await expect(page.getByText('Your role does not include permission to view membership plans.')).toBeVisible();
        const response = await page.request.get(`${LOCAL_API_URL}/membership-plans`, {
          headers: { 'x-organization-id': organization, authorization: `Bearer ${acceptance.auth.tokenFor(MEMBER_FIXTURES.readOnly)}` },
        });
        expect(response.status()).toBe(403);
      }
    });

    if (activated) {
      test('missing read grant denies direct navigation', async ({ page }) => {
        await signIn(page, MEMBER_FIXTURES.createAndRead);
        await page.goto(detail);
        await expect(page.getByText('Your role does not include permission to view membership plans.')).toBeVisible();
      });

      test('zero-site staff can read organization-wide plans', async ({ page }) => {
        await signIn(page, MEMBER_FIXTURES.zeroSites);
        await page.goto(list);
        await expect(page.getByRole('link', { name: 'View plan' })).toBeVisible();
        await page.goto(detail);
        await expect(page.getByRole('heading', { name: 'Integration monthly' })).toBeVisible();
      });

      test('read grant never exposes or authorizes Owner writes', async ({ page }) => {
        await signIn(page, MEMBER_FIXTURES.readOnly);
        await page.goto(list);
        await expect(page.getByRole('link', { name: 'Add plan' })).toHaveCount(0);
        await page.goto(`${LOCAL_WEB_URL}/dashboard/plans/${planId}/edit?organization=${organization}`);
        await expect(page.getByText('Only an Owner can manage membership plans.')).toBeVisible();
        const headers = { 'x-organization-id': organization, authorization: `Bearer ${acceptance.auth.tokenFor(MEMBER_FIXTURES.readOnly)}` };
        const create = await page.request.post(`${LOCAL_API_URL}/membership-plans`, { headers, data: { name: 'Forbidden', durationMonths: 1, price: '1.00', currency: 'MAD' } });
        expect(create.status()).toBe(403);
        const update = await page.request.patch(`${LOCAL_API_URL}/membership-plans/${planId}`, { headers, data: { price: '1.00' } });
        expect(update.status()).toBe(403);
      });

      test('an API outage remains unavailable instead of permission denied', async ({ page }) => {
        await signIn(page, MEMBER_FIXTURES.readOnly);
        await page.goto(detail);
        await expect(page.getByRole('heading', { name: 'Integration monthly' })).toBeVisible();
        await acceptance.harness.stopApi();
        await page.goto(list);
        await expect(page.getByText(/temporarily unavailable|could not load|cannot reach|unable to load/i).first()).toBeVisible();
        await expect(page.getByText('Your role does not include permission to view membership plans.')).toHaveCount(0);
      });
    }
  });
}
