import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { captureProofScreenshot } from '../proof-screenshot.ts';
import { ownerFunctionalTest, expect } from './journey-fixtures.ts';
import { expectContainedViewport, membersUrl, memberUrl, searchMember, signIn } from './browser-steps.ts';
import { identityContextOptions } from './evidence.ts';
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from './local-harness.ts';

const test = ownerFunctionalTest.extend<{}, { listRequests: string[] }>({
  listRequests: [[], { scope: 'worker' }],
  webApiResponseStatus: async ({ listRequests }, use) => {
    await use(({ method, path }) => {
      if (method === 'GET' && path.startsWith('/members?')) listRequests.push(path);
    });
  },
});

test('finds a member by old number and short code from the dashboard and members list', async ({ page, acceptance }) => {
  const owner = JOURNEY_FIXTURES.owner;
  const memberId = randomUUID();
  const twinId = randomUUID();
  const number = '987654321012345';
  const oldNumber = 'GT-' + number;
  acceptance.harness.adminSql(`
    INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, phone, status, member_number)
    OVERRIDING SYSTEM VALUE
    VALUES
      ('${memberId}', '${owner.organizationId}', '${JOURNEY_SITES.primary.id}', 'NumberSearch', 'Fixture', '+212612345678', 'active', ${number}),
      ('${twinId}', '${owner.organizationId}', '${JOURNEY_SITES.secondary.id}', 'NumberSearch', 'Fixture-${'e'.repeat(60)}', NULL, 'inactive', 987654321012346);
  `);
  const codes = new Map(acceptance.harness.queryRows(`SELECT id::text, member_code::text AS code FROM app.customers WHERE id IN ('${memberId}', '${twinId}')`)
    .map((row) => [String(row.id), String(row.code)]));
  const code = codes.get(memberId)!;
  const twinCode = codes.get(twinId)!;
  try {
    expect(code).toMatch(/^[1-9][0-9]{2,}$/);
    expect(twinCode).not.toBe(code);
    await page.goto(`${LOCAL_WEB_URL}/dashboard?organization=${encodeURIComponent(owner.organizationId)}`);
    const area = await searchMember(page, '  ' + oldNumber.toLowerCase() + '  ');
    const found = area.getByRole('listitem').filter({ hasText: 'NumberSearch Fixture' });
    await expect(found).toHaveCount(1);
    await expect(found).toContainText('Trouvé par : Code');
    await found.getByRole('link', { name: 'Voir le profil : NumberSearch Fixture', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(memberId));
    await page.goto(membersUrl(owner.organizationId));
    await page.getByLabel('Rechercher des membres', { exact: true }).fill(oldNumber);
    await expect(page).toHaveURL((url) => url.searchParams.get('q') === oldNumber);
    await expect(page.getByRole('status').filter({ hasText: 'Actualisation des résultats…' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Voir le membre', exact: true })).toHaveCount(1);
    await expect(page.getByText('NumberSearch Fixture')).toBeVisible();
    await expect(page.getByRole('listitem').filter({ has: page.getByText(code, { exact: true }) })).toContainText(`+212612345678 · ${JOURNEY_SITES.primary.name}`);
    await page.getByRole('link', { name: 'Voir le membre', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(memberId));
    await expect(page.getByRole('dialog', { name: 'Fiche du membre', exact: true }).getByText(code, { exact: true })).toBeVisible();

    await page.goto(membersUrl(owner.organizationId));
    await page.getByLabel('Rechercher des membres', { exact: true }).fill(code);
    await expect(page).toHaveURL((url) => url.searchParams.get('q') === code);
    await expect(page.getByRole('status').filter({ hasText: 'Actualisation des résultats…' })).toHaveCount(0);
    await expect(page.getByRole('listitem').filter({ hasText: 'NumberSearch' })).toHaveCount(1);
    await expect(page.getByRole('listitem').filter({ hasText: 'NumberSearch' }).getByText(code, { exact: true })).toBeVisible();
    await expect(page.getByRole('main').getByText(/GT-/)).toHaveCount(0);

    await expectContainedViewport(page, { path: `${membersUrl(owner.organizationId)}&q=NumberSearch`, width: 390, height: 844 });
    await expect(page.getByRole('link', { name: 'Voir le membre', exact: true })).toHaveCount(2);
    const twin = page.getByRole('listitem').filter({ has: page.getByText(twinCode, { exact: true }) });
    await expect(twin).toContainText(`Sans téléphone · ${JOURNEY_SITES.secondary.name}`);
    await expect(twin.getByText('Inactif', { exact: true })).toBeVisible();
    await expectContainedViewport(page, { path: memberUrl(twinId, owner.organizationId), width: 390, height: 844 });
    await expect(page.getByRole('main').getByText(twinCode, { exact: true })).toBeVisible();
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE id IN ('${memberId}', '${twinId}');`);
  }
});

// quarantine: #109 existing multi-step journey timeout override
test.setTimeout(120_000);

test('member search, site and status filters survive pagination and can be cleared', async ({ page, acceptance, browser, listRequests }, testInfo) => {
  const owner = JOURNEY_FIXTURES.owner;
  const primary = JOURNEY_SITES.primary;
  const secondary = JOURNEY_SITES.secondary;
  const foreign = JOURNEY_SITES.foreign;
  const prefix = `QA List ${randomUUID().slice(0, 8)}`;
  const oldestId = randomUUID();
  const activeIds = [oldestId, ...Array.from({ length: 25 }, () => randomUUID())];
  const inactiveId = randomUUID();
  const secondaryId = randomUUID();
  const foreignId = randomUUID();
  const ids = [...activeIds, inactiveId, secondaryId, foreignId];
  const href = (id: string) => `/dashboard/members/${id}?organization=${owner.organizationId}`;
  const identityHref = (id: string) => new RegExp(`^${href(id).replace('?', '\\?')}(?:&|$)`);
  const profile = page.getByRole('heading', { name: `${prefix} Active0`, exact: true });
  const links = page.getByRole('link', { name: 'Voir le membre', exact: true });
  const filters = page.getByRole('form', { name: 'Filtrer les membres', exact: true });
  const expectedList = new URL(membersUrl(owner.organizationId));
  expectedList.searchParams.set('q', prefix);
  expectedList.searchParams.set('siteId', primary.id);
  expectedList.searchParams.set('status', 'active');
  expectedList.searchParams.set('offset', '25');
  const expectedRequest = `/members?${new URLSearchParams({ limit: '25', offset: '25', q: prefix, siteId: primary.id, status: 'active', include: 'membership-summary' })}`;

  async function expectRestoredList(currentPage: Page, expectedHref = expectedList.href) {
    await expect(currentPage, 'the profile return restores the filtered Members page').toHaveURL(expectedHref);
    await expect(currentPage.getByLabel('Rechercher des membres', { exact: true })).toHaveValue(prefix);
    await expect(currentPage.getByLabel('Site', { exact: true })).toHaveValue(primary.id);
    await expect(currentPage.getByLabel('Statut', { exact: true })).toHaveValue('active');
    await expect(currentPage.getByRole('link', { name: 'Voir le membre', exact: true })).toHaveCount(1);
    await expect(currentPage.getByRole('link', { name: 'Voir le membre', exact: true })).toHaveAttribute('href', identityHref(oldestId));
    await expect(currentPage.getByRole('navigation', { name: 'Pages des membres' })).toContainText('Résultats 26–26');
  }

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

      const clear = filters.getByRole('link', { name: 'Réinitialiser', exact: true });
      const search = filters.getByLabel('Rechercher des membres', { exact: true });
      const status = filters.getByLabel('Statut', { exact: true });
      await page.goto(membersUrl(owner.organizationId));
      await expect(search).toBeEnabled();
      await expect(clear).toHaveCount(0);
      const before = [await search.boundingBox(), await status.boundingBox()];
      await search.fill('   ');
      await expect(clear).toHaveCount(0);
      await search.fill(prefix);
      await expect(clear).toBeVisible();
      expect([await search.boundingBox(), await status.boundingBox()], 'the fields stay in place').toEqual(before);
      await filters.getByLabel('Site', { exact: true }).selectOption({ label: primary.name });
      await filters.getByLabel('Statut', { exact: true }).selectOption({ label: 'Actif' });
      await expect(page).toHaveURL((url) => url.searchParams.get('q') === prefix && url.searchParams.get('status') === 'active');
    });

    await test.step('start searching on the first character and keep newer results when a request is slow', async () => {
      const search = filters.getByLabel('Rechercher des membres', { exact: true });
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
        await expect(page.getByRole('status').filter({ hasText: 'Actualisation des résultats…' })).toBeVisible();
        await search.fill(prefix);
        await expect(page).toHaveURL((url) => url.searchParams.get('q') === prefix);
        await expect(search).toHaveValue(prefix);
        await expect(search).toBeFocused();
        await expect(page.getByRole('status').filter({ hasText: 'Actualisation des résultats…' })).toHaveCount(0);
      } finally {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        releaseSlowRequest();
      }
    });

    await test.step('rapid typing coalesces into one filtered list request', async () => {
      const search = filters.getByLabel('Rechercher des membres', { exact: true });
      const rapidStartQuery = `${prefix}-rapid-start`;
      const rapidFinalQuery = `${prefix}-coalesce`;
      await search.fill(rapidStartQuery);
      await expect(page).toHaveURL((url) => url.searchParams.get('q') === rapidStartQuery);
      await expect(page.getByRole('status').filter({ hasText: 'Actualisation des résultats…' })).toHaveCount(0);

      await search.fill('');
      await expect(page).toHaveURL((url) => !url.searchParams.has('q'));
      await expect(page.getByRole('status').filter({ hasText: 'Actualisation des résultats…' })).toHaveCount(0);

      const rscRequests: string[] = [];
      const onRscRequest = (request: any) => {
        const url = new URL(request.url());
        if (request.method() === 'GET' && url.pathname === '/dashboard/members') rscRequests.push(request.url());
      };
      page.on('request', onRscRequest);
      const beforeUpstream = listRequests.length;
      const beforeRsc = rscRequests.length;
      await search.fill(rapidFinalQuery.slice(0, -3));
      await search.pressSequentially(rapidFinalQuery.slice(-3), { delay: 175 });
      await expect(page).toHaveURL((url) => url.searchParams.get('q') === rapidFinalQuery);
      await expect(page.getByRole('status').filter({ hasText: 'Actualisation des résultats…' })).toHaveCount(0);
      page.off('request', onRscRequest);
      const upstreamCount = listRequests.length - beforeUpstream;
      const rscCount = rscRequests.length - beforeRsc;
      await test.info().attach('Rapid typing coalescing', {
        body: JSON.stringify({ rapidStartQuery, rapidFinalQuery, upstreamCount, rscCount }),
        contentType: 'application/json',
      });
      expect(upstreamCount, 'rapid typing should coalesce into one filtered list request').toBe(1);
    });

    await test.step('held older transition applies after newer request commits', async () => {
      const search = filters.getByLabel('Rechercher des membres', { exact: true });
      const older = 'held-older';
      const newer = 'held-newer';
      await search.fill(older);
      await expect(page).toHaveURL((url) => url.searchParams.get('q') === older);
      await expect(page.getByRole('status').filter({ hasText: 'Actualisation des résultats…' })).toHaveCount(0);

      const newerQuery = (url: URL) => url.pathname === '/dashboard/members' && url.searchParams.get('q') === newer;
      let releaseSlowRequest!: () => void;
      const slowRequest = new Promise<void>((resolve) => { releaseSlowRequest = resolve; });
      await page.route(newerQuery, async (route) => {
        await slowRequest;
        await route.continue();
      });
      try {
        await search.fill(newer);
        await Promise.all([
          page.waitForRequest((request) => newerQuery(new URL(request.url()))),
          search.press('Enter'),
        ]);
        await search.fill(older);
        releaseSlowRequest();
        await expect(page).toHaveURL((url) => url.searchParams.get('q') === older, { timeout: 5000 });
        await expect(search).toHaveValue(older);
        await expect(page.getByRole('status').filter({ hasText: 'Actualisation des résultats…' })).toHaveCount(0);
      } finally {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        releaseSlowRequest();
      }
    });

    await test.step('restore prefix before original pagination', async () => {
      const search = filters.getByLabel('Rechercher des membres', { exact: true });
      await search.fill(prefix);
      await expect(page).toHaveURL((url) => url.searchParams.get('q') === prefix);
      await expect(page.getByRole('status').filter({ hasText: 'Actualisation des résultats…' })).toHaveCount(0);
      await expect(links).toHaveCount(25);
    });

    await test.step('page through exactly the active primary-site matches', async () => {
      const expectedFirstPage = activeIds.slice(1).reverse().map(href);
      await expect(links, 'the first filtered page contains 25 members').toHaveCount(25);
      const identities = () => links.evaluateAll((nodes) => nodes.map((node) => {
        const url = new URL((node as HTMLAnchorElement).href);
        return `${url.pathname}?organization=${url.searchParams.get('organization')}`;
      }));
      await expect.poll(identities, {
        message: 'page one contains the arranged identities in newest-first order',
      }).toEqual(expectedFirstPage);
      const next = page.getByRole('link', { name: 'Page suivante', exact: true });
      await next.click();
      await expect(page, 'pagination preserves all filters and organization').toHaveURL((url) =>
        url.searchParams.get('organization') === owner.organizationId &&
        url.searchParams.get('q') === prefix && url.searchParams.get('siteId') === primary.id &&
        url.searchParams.get('status') === 'active' && url.searchParams.get('offset') === '25');
      await expect(links, 'only the final matching member remains').toHaveCount(1);
      await expect(links, 'page two contains the oldest matching identity').toHaveAttribute('href', identityHref(oldestId));
      await expect(next, 'the final page has no next control').toHaveCount(0);
    });

    await test.step('close the profile popup on the same filtered Members page', async () => {
      const pageTwoUrl = page.url();
      await links.click();
      const popup = page.getByRole('dialog', { name: 'Fiche du membre', exact: true });
      await expect(popup.getByRole('heading', { level: 1, name: `${prefix} Active0`, exact: true })).toBeVisible();
      const before = listRequests.length;
      await popup.getByRole('button', { name: 'Fermer la fenêtre', exact: true }).click();
      await expect(popup).toHaveCount(0);
      await expectRestoredList(page, pageTwoUrl);
      expect(listRequests.slice(before), 'closing the profile reads no list').toEqual([]);
    });

    await test.step('restore the filtered Members page from the full page', async () => {
      await links.click();
      await expect(profile).toBeVisible();
      await page.reload();
      await expect(profile).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const before = listRequests.length;
      await page.getByRole('link', { name: 'Retour aux membres', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Membres', exact: true })).toBeVisible();
      await captureProofScreenshot(page, testInfo, 'members-return');
      await expectRestoredList(page);
      expect(listRequests.slice(before), 'Back to Members issues one filtered list request').toEqual([expectedRequest]);
    });

    await test.step('repeat the profile visit and return with native Back', async () => {
      await links.click();
      await expect(profile).toBeVisible();
      const beforeNativeBack = listRequests.length;
      await page.goBack();
      await expectRestoredList(page);
      expect(listRequests.slice(beforeNativeBack), 'browser Back closes the popup without a list read').toEqual([]);
    });

    await test.step('return from page two to the first page of the same results', async () => {
      const expectedFirstPage = activeIds.slice(1).reverse().map(identityHref);
      await page.getByRole('link', { name: 'Page précédente', exact: true }).click();
      await expect(links, 'Previous returns to the same 25 records').toHaveCount(25);
      await expect.poll(() => links.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href'))), {
        message: 'backward pagination preserves the original record set',
      }).toEqual(expectedFirstPage.map((expected) => expect.stringMatching(expected)));
    });

    await test.step('change status and site without leaking other records', async () => {
      await filters.getByLabel('Statut', { exact: true }).selectOption({ label: 'Inactif' });
      await expect(links, 'status filtering returns one inactive member').toHaveCount(1);
      await expect(links, 'the inactive result is the arranged primary-site member').toHaveAttribute('href', identityHref(inactiveId));
      await filters.getByLabel('Site', { exact: true }).selectOption({ label: secondary.name });
      await filters.getByLabel('Statut', { exact: true }).selectOption({ label: 'Actif' });
      await expect(links, 'site filtering returns one active secondary-site member').toHaveCount(1);
      await expect(links, 'the secondary result excludes the foreign organization').toHaveAttribute('href', identityHref(secondaryId));
    });

    await test.step('recover from empty search results by clearing filters', async () => {
      await filters.getByLabel('Rechercher des membres', { exact: true }).fill(prefix.slice(1));
      await expect(page.getByRole('heading', { name: 'Aucun membre ne correspond', exact: true }), 'empty search has an explicit result state').toBeVisible();
      await expect(links, 'empty search contains no member links').toHaveCount(0);
      await expect(filters.getByLabel('Rechercher des membres', { exact: true })).toBeFocused();
      const clearFilters = filters.getByRole('link', { name: 'Réinitialiser', exact: true });
      const newTab = page.context().waitForEvent('page');
      await clearFilters.click({ modifiers: ['ControlOrMeta'] });
      const clearedTab = await newTab;
      await expect(clearedTab).toHaveURL(membersUrl(owner.organizationId));
      await expect(filters.getByLabel('Rechercher des membres', { exact: true })).toHaveValue(prefix.slice(1));
      await clearedTab.close();
      await clearFilters.click();
      await expect(page, 'clearing retains organization scope').toHaveURL(membersUrl(owner.organizationId));
      await expect(filters.getByLabel('Rechercher des membres', { exact: true }), 'search is cleared').toHaveValue('');
      await expect(filters.getByLabel('Site', { exact: true }), 'site is cleared').toHaveValue('');
      await expect(filters.getByLabel('Statut', { exact: true }), 'status is cleared').toHaveValue('');
      await expect(page.getByRole('heading', { name: 'Aucun membre ne correspond', exact: true }), 'the list recovers from its empty state').toHaveCount(0);
      await expect(links, 'the cleared list contains records again').toHaveCount(25);
      await expect(clearFilters, 'the action leaves with the filters').toHaveCount(0);
      await expect(filters.getByLabel('Rechercher des membres', { exact: true })).toBeFocused();
    });

    await test.step('keep Staff site scope and profile membership pagination independent', async () => {
      const staffContext = await browser.newContext({
        ...identityContextOptions(),
        storageState: { cookies: [], origins: [] },
      });
      try {
        const staffPage = await staffContext.newPage();
        await signIn(staffPage, JOURNEY_FIXTURES.manager);
        await staffPage.goto(expectedList.href);
        await expectRestoredList(staffPage);
        await expect(staffPage.getByRole('option', { name: secondary.name })).toHaveCount(0);
        await expect(staffPage.getByRole('listitem').filter({ hasText: `${prefix} Active0` })).toContainText(`Sans téléphone · ${primary.name}`);
        await staffPage.getByRole('link', { name: 'Voir le membre', exact: true }).click();
        await expect(staffPage.getByRole('heading', { name: `${prefix} Active0`, exact: true })).toBeVisible();
        const back = staffPage.getByRole('link', { name: 'Retour aux membres', exact: true });
        const profilePage = new URL(staffPage.url());
        profilePage.searchParams.set('membershipOffset', '25');
        await staffPage.goto(profilePage.href);
        const membershipPages = staffPage.getByRole('navigation', { name: 'Pages des abonnements' });
        await expect(membershipPages).toContainText('Résultats 25–25');
        await membershipPages.getByRole('link', { name: 'Page précédente', exact: true }).click();
        await expect(membershipPages).toContainText('Résultats 0–0');
        const before = listRequests.length;
        await back.click();
        await expectRestoredList(staffPage);
        expect(listRequests.slice(before), 'Staff return issues one scoped filtered request').toEqual([expectedRequest]);
        await captureProofScreenshot(staffPage, testInfo, 'staff-members-return');

        await staffPage.goto(href(oldestId));
        await back.click();
        await expect(staffPage).toHaveURL(membersUrl(owner.organizationId));
        await expect(staffPage.getByLabel('Rechercher des membres', { exact: true })).toHaveValue('');

        await staffPage.goto(`${href(oldestId)}&status=invalid`);
        await back.click();
        await expect(staffPage.getByText('Vérifiez les informations du membre, puis réessayez.')).toBeVisible();

        for (const site of [secondary, foreign]) {
          await staffPage.goto(`${href(oldestId)}&siteId=${site.id}`);
          await back.click();
          await expect(staffPage.getByText('Vous n’avez pas accès à cette salle ou à ce site.')).toBeVisible();
          await expect(staffPage.getByRole('link', { name: 'Voir le membre', exact: true })).toHaveCount(0);
          await staffPage.getByRole('link', { name: 'Réinitialiser', exact: true }).click();
          await expect(staffPage).toHaveURL(membersUrl(owner.organizationId));
        }
      } finally {
        await staffContext.close();
      }
    });
  } finally {
    acceptance.harness.adminSql(`DELETE FROM app.customers WHERE id IN (${ids.map((id) => `'${id}'`).join(',')});`);
  }
});
