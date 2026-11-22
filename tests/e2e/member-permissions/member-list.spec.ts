import { randomUUID } from 'node:crypto';
import { test, expect } from './journey-fixtures.ts';
import { membersUrl, signIn } from './browser-steps.ts';
import { JOURNEY_FIXTURES, JOURNEY_SITES } from './local-harness.ts';

test.use({ activatedActions: [] });
test.setTimeout(120_000);

test('member search, site and status filters survive pagination and can be cleared', async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const primary = JOURNEY_SITES.primary;
  const secondary = JOURNEY_SITES.secondary;
  const foreign = JOURNEY_SITES.foreign;
  const prefix = `List${randomUUID()}`;
  const oldestId = randomUUID();
  const activeIds = [oldestId, ...Array.from({ length: 25 }, () => randomUUID())];
  const inactiveId = randomUUID();
  const secondaryId = randomUUID();
  const foreignId = randomUUID();
  const ids = [...activeIds, inactiveId, secondaryId, foreignId];
  const href = (id: string) => `/dashboard/members/${id}?organization=${owner.organizationId}`;
  const links = page.getByRole('link', { name: 'View member', exact: true });
  const filters = page.getByRole('form', { name: 'Filter members', exact: true });

  try {
    await test.step('arrange two pages plus excluded site, organization and status records', async () => {
      const activeRows = activeIds.map((id, index) =>
        `('${id}', '${owner.organizationId}', '${primary.id}', '${prefix}', 'Active${index}', 'active', '2025-01-01T00:00:00Z'::timestamptz + ${index} * interval '1 second')`);
      acceptance.harness.adminSql(`INSERT INTO app.customers
        (id, organization_id, site_id, first_name, last_name, status, created_at) VALUES
        ${activeRows.join(',')},
        ('${inactiveId}', '${owner.organizationId}', '${primary.id}', '${prefix}', 'Inactive', 'inactive', now()),
        ('${secondaryId}', '${owner.organizationId}', '${secondary.id}', '${prefix}', 'Secondary', 'active', now()),
        ('${foreignId}', '${foreign.organizationId}', '${foreign.id}', '${prefix}', 'Foreign', 'active', now());`);
      await signIn(page, owner);
      await page.goto(membersUrl(owner.organizationId));
      await filters.getByLabel('Search members', { exact: true }).fill(prefix);
      await filters.getByLabel('Site', { exact: true }).selectOption({ label: primary.name });
      await filters.getByLabel('Status', { exact: true }).selectOption({ label: 'Active' });
      await expect(page).toHaveURL((url) => url.searchParams.get('q') === prefix && url.searchParams.get('status') === 'active');
    });

    await test.step('start searching on the first character and keep newer results when a request is slow', async () => {
      const search = filters.getByLabel('Search members', { exact: true });
      const firstQuery = (url: URL) => url.pathname === '/dashboard/members' && url.searchParams.get('q') === 'Z';
      let releaseSlowRequest!: () => void;
      const slowRequest = new Promise<void>((resolve) => { releaseSlowRequest = resolve; });
      await page.route(firstQuery, async (route) => {
        await slowRequest;
        await route.continue();
      });
      try {
        await search.evaluate((field) => field.addEventListener('input', () => performance.mark('member-search-input'), { once: true }));
        await Promise.all([
          page.waitForRequest((request) => firstQuery(new URL(request.url()))),
          search.fill('Z'),
        ]);
        const observedDelay = await page.evaluate(() => performance.now() - performance.getEntriesByName('member-search-input')[0].startTime);
        await test.info().attach('First-character request delay', {
          body: JSON.stringify({ inputToRequestObservedMs: observedDelay }),
          contentType: 'application/json',
        });
        await expect(page.getByRole('status').filter({ hasText: 'Updating results...' })).toBeVisible();
        await search.fill(prefix);
        await expect(page).toHaveURL((url) => url.searchParams.get('q') === prefix);
        await expect(search).toHaveValue(prefix);
        await expect(search).toBeFocused();
        await expect(page.getByRole('status').filter({ hasText: 'Updating results...' })).toHaveCount(0);
      } finally {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        releaseSlowRequest();
      }
    });

    await test.step('page through exactly the active primary-site matches', async () => {
      const expectedFirstPage = activeIds.slice(1).reverse().map(href);
      await expect(links, 'the first filtered page contains 25 members').toHaveCount(25);
      await expect.poll(() => links.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href'))), {
        message: 'page one contains the arranged identities in newest-first order',
      }).toEqual(expectedFirstPage);
      const next = page.getByRole('link', { name: 'Next page', exact: true });
      await next.click();
      await expect(page, 'pagination preserves all filters and organization').toHaveURL((url) =>
        url.searchParams.get('organization') === owner.organizationId &&
        url.searchParams.get('q') === prefix && url.searchParams.get('siteId') === primary.id &&
        url.searchParams.get('status') === 'active' && url.searchParams.get('offset') === '25');
      await expect(links, 'only the final matching member remains').toHaveCount(1);
      await expect(links, 'page two contains the oldest matching identity').toHaveAttribute('href', href(oldestId));
      await expect(next, 'the final page has no next control').toHaveCount(0);
      await page.getByRole('link', { name: 'Previous page', exact: true }).click();
      await expect(links, 'Previous returns to the same 25 records').toHaveCount(25);
      await expect.poll(() => links.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href'))), {
        message: 'backward pagination preserves the original record set',
      }).toEqual(expectedFirstPage);
    });

    await test.step('change status and site without leaking other records', async () => {
      await filters.getByLabel('Status', { exact: true }).selectOption({ label: 'Inactive' });
      await expect(links, 'status filtering returns one inactive member').toHaveCount(1);
      await expect(links, 'the inactive result is the arranged primary-site member').toHaveAttribute('href', href(inactiveId));
      await filters.getByLabel('Site', { exact: true }).selectOption({ label: secondary.name });
      await filters.getByLabel('Status', { exact: true }).selectOption({ label: 'Active' });
      await expect(links, 'site filtering returns one active secondary-site member').toHaveCount(1);
      await expect(links, 'the secondary result excludes the foreign organization').toHaveAttribute('href', href(secondaryId));
    });

    await test.step('recover from empty search results by clearing filters', async () => {
      await filters.getByLabel('Search members', { exact: true }).fill(`Missing${prefix}`);
      await expect(page.getByRole('heading', { name: 'No matching members', exact: true }), 'empty search has an explicit result state').toBeVisible();
      await expect(links, 'empty search contains no member links').toHaveCount(0);
      await expect(filters.getByLabel('Search members', { exact: true })).toBeFocused();
      const clearFilters = filters.getByRole('link', { name: 'Clear filters', exact: true });
      const newTab = page.context().waitForEvent('page');
      await clearFilters.click({ modifiers: ['ControlOrMeta'] });
      const clearedTab = await newTab;
      await expect(clearedTab).toHaveURL(membersUrl(owner.organizationId));
      await expect(filters.getByLabel('Search members', { exact: true })).toHaveValue(`Missing${prefix}`);
      await clearedTab.close();
      await clearFilters.click();
      await expect(page, 'clearing retains organization scope').toHaveURL(membersUrl(owner.organizationId));
      await expect(filters.getByLabel('Search members', { exact: true }), 'search is cleared').toHaveValue('');
      await expect(filters.getByLabel('Site', { exact: true }), 'site is cleared').toHaveValue('');
      await expect(filters.getByLabel('Status', { exact: true }), 'status is cleared').toHaveValue('');
      await expect(page.getByRole('heading', { name: 'No matching members', exact: true }), 'the list recovers from its empty state').toHaveCount(0);
      await expect(links, 'the cleared list contains records again').toHaveCount(25);
    });
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE id IN (${ids.map((id) => `'${id}'`).join(',')});`);
  }
});
