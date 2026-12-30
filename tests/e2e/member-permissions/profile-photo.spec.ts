import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';

import { captureProofScreenshot } from '../proof-screenshot.ts';
import { ownerFunctionalTest as test, expect } from './journey-fixtures.ts';
import { memberUrl, signIn } from './browser-steps.ts';
import { JOURNEY_FIXTURES, JOURNEY_SITES, LOCAL_WEB_URL } from './local-harness.ts';

const owner = JOURNEY_FIXTURES.owner;

test.describe.configure({ mode: 'serial' });

async function phonePhoto(page: Page): Promise<Buffer> {
  const encoded = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 4032;
    canvas.height = 3024;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable');
    const pixels = context.createImageData(canvas.width, canvas.height);
    let state = 7;
    for (let index = 0; index < pixels.data.length; index += 4) {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      const top = index / 4 < (canvas.width * canvas.height) / 2;
      const grain = (state >>> 16) % 60;
      pixels.data[index] = (top ? 190 : 20) + grain;
      pixels.data[index + 1] = 40 + grain;
      pixels.data[index + 2] = (top ? 20 : 190) + grain;
      pixels.data[index + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('Photo fixture failed');
    return new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.readAsDataURL(blob);
    });
  });
  const jpeg = Buffer.from(encoded, 'base64');
  const rotated = Buffer.from('ffe10022457869660000' + '49492a0008000000' + '0100' + '120103000100000006000000' + '00000000', 'hex');
  return Buffer.concat([jpeg.subarray(0, 2), rotated, jpeg.subarray(2)]);
}

async function choose(page: Page, buffer: Buffer): Promise<void> {
  await page.locator('input[type="file"]').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer });
}

async function sidesOf(page: Page, bytes: Buffer): Promise<{ width: number; height: number; left: number[]; right: number[] }> {
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/webp;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable');
    context.drawImage(image, 0, 0);
    const at = (x: number) => [...context.getImageData(x, 128, 1, 1).data];
    return { width: canvas.width, height: canvas.height, left: at(30), right: at(226) };
  }, bytes.toString('base64'));
}

async function expectLoadedPhoto(page: Page, name: string): Promise<void> {
  const photo = page.getByRole('img', { name, exact: true });
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBe(256);
}

test('an operator crops, saves, reuses and removes a large member photo', async ({ page, acceptance }, testInfo) => {
  const { storage } = acceptance.auth;
  const memberId = randomUUID();
  acceptance.harness.adminSql(`INSERT INTO app.customers (id, organization_id, site_id, first_name, last_name, status)
    VALUES ('${memberId}', '${owner.organizationId}', '${JOURNEY_SITES.primary.id}', 'Photo', 'Fixture', 'active');`);
  const photoRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/profile-photos/')) photoRequests.push(request.method());
  });
  await page.goto(memberUrl(memberId, owner.organizationId));
  await expect(page.getByRole('img', { name: 'Aucune photo de profil' })).toBeVisible();
  expect(photoRequests).toEqual([]);

  await choose(page, Buffer.from('not an image'));
  const dialog = page.getByRole('dialog', { name: 'Ajuster la photo' });
  await expect(dialog.getByRole('alert')).toContainText('ne peut pas être ouverte');
  await dialog.getByRole('button', { name: 'Annuler' }).click();
  await expect(page.getByRole('button', { name: 'Choisir une photo' })).toBeFocused();

  const original = await phonePhoto(page);
  expect(original.length).toBeGreaterThan(5_000_000);
  await choose(page, original);
  await expect(dialog.getByRole('img', { name: 'Aperçu de la photo recadrée' })).toBeVisible();
  await dialog.getByRole('slider', { name: 'Zoom' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('slider', { name: 'Zoom' })).toHaveValue('1.01');
  await captureProofScreenshot(page, testInfo, 'profile-photo-crop');
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(page.getByRole('status').filter({ hasText: 'Photo enregistrée.' })).toBeVisible();
  await expectLoadedPhoto(page, 'Photo de Photo Fixture');

  const [stored] = [...storage.objects].filter(([name]) => name.startsWith(`members/${owner.organizationId}/${memberId}/`));
  if (!stored) throw new Error('The photo was not stored');
  await testInfo.attach('photo-sizes.json', { body: JSON.stringify({ original: original.length, stored: stored[1].bytes.length }), contentType: 'application/json' });
  expect(stored[1].contentType).toBe('image/webp');
  expect(stored[1].bytes.length).toBeLessThanOrEqual(50_000);
  const sides = await sidesOf(page, stored[1].bytes);
  expect([sides.width, sides.height]).toEqual([256, 256]);
  expect(sides.left[2]).toBeGreaterThan(sides.left[0] ?? 255);
  expect(sides.right[0]).toBeGreaterThan(sides.right[2] ?? 255);

  await page.reload();
  await expectLoadedPhoto(page, 'Photo de Photo Fixture');
  const storageRequests = storage.requests.length;
  const statuses: number[] = [];
  page.on('response', (response) => {
    if (response.url().includes('/api/profile-photos/')) statuses.push(response.status());
  });
  await page.reload();
  await expectLoadedPhoto(page, 'Photo de Photo Fixture');
  expect(storage.requests.length).toBe(storageRequests);
  expect(statuses).toHaveLength(1);
  await captureProofScreenshot(page, testInfo, 'profile-photo-member');

  const setVersion = (version: string) => acceptance.harness.adminSql(`UPDATE app.customers SET photo_version = ${version} WHERE id = '${memberId}';`);
  const savedVersion = stored[0].slice(stored[0].lastIndexOf('/') + 1, -'.webp'.length);
  setVersion('NULL');
  await page.getByRole('link', { name: 'Modifier le membre' }).click();
  const edit = page.getByRole('dialog', { name: 'Modifier le membre' });
  await edit.getByLabel('Nom complet', { exact: true }).fill('Photo Edited');
  await edit.getByRole('button', { name: 'Enregistrer le membre' }).click();
  await expect(edit).toBeHidden();
  await expect(page.getByRole('img', { name: 'Aucune photo de profil' })).toBeVisible();
  setVersion(`'${savedVersion}'`);
  await page.reload();
  await expectLoadedPhoto(page, 'Photo de Photo Edited');

  const removal = page.getByRole('button', { name: 'Supprimer la photo' });
  await page.route('**/api/profile-photos/**', (route) => route.fulfill({ status: 503 }), { times: 1 });
  await removal.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Impossible de supprimer la photo.' })).toBeVisible();
  await expect(removal).toBeFocused();

  let settleRemoval = () => {};
  const removalHeld = new Promise<void>((resolve) => { settleRemoval = resolve; });
  await page.route('**/api/profile-photos/**', async (route) => {
    await removalHeld;
    await route.fulfill({ status: 503 });
  }, { times: 1 });
  await removal.press('Enter');
  await expect(removal).toBeDisabled();
  await choose(page, original);
  await expect(dialog.waitFor({ state: 'visible', timeout: 1_500 })).rejects.toThrow('Timeout');
  settleRemoval();
  await expect(dialog.getByRole('img', { name: 'Aperçu de la photo recadrée' })).toBeVisible();
  await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await dialog.getByRole('button', { name: 'Annuler' }).click();
  await expect(page.getByRole('button', { name: 'Changer la photo' })).toBeFocused();

  await removal.press('Enter');
  await expect(page.getByRole('img', { name: 'Aucune photo de profil' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choisir une photo' })).toBeFocused();
  expect([...storage.objects.keys()].filter((name) => name.includes(memberId))).toEqual([]);

  await page.getByRole('link', { name: 'Membres', exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Membres', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Choisir une photo' })).toBeVisible();
});

test('an account photo appears in the account menu and on the staff page on a phone', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${LOCAL_WEB_URL}/dashboard`);
  const menu = page.getByRole('button', { name: 'Menu du compte' });
  await menu.click();
  await expect(page.getByRole('menuitem', { name: 'Changer le mot de passe' })).toHaveAttribute('href', '/forgot-password?intent=change');
  await page.getByRole('menuitem', { name: 'Mon profil' }).click();
  const profile = page.getByRole('dialog', { name: 'Mon profil' });
  await expect(profile).toBeVisible();
  await expect(page.getByRole('img', { name: 'Aucune photo de profil' })).toBeVisible();
  const revisionReload = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame());
  await page.evaluate(() => {
    document.cookie = 'gymtrack-session-revision=changed-session; Path=/; SameSite=Lax';
    window.dispatchEvent(new Event('focus'));
  });
  await revisionReload;
  await page.getByRole('button', { name: 'Menu du compte' }).click();
  await page.getByRole('menuitem', { name: 'Mon profil' }).click();
  await expect(page.getByRole('button', { name: 'Choisir une photo' })).toBeVisible();
  await choose(page, await phonePhoto(page));
  const dialog = page.getByRole('dialog', { name: 'Ajuster la photo' });
  const preview = dialog.getByRole('img', { name: 'Aperçu de la photo recadrée' });
  const box = await preview.boundingBox();
  if (!box) throw new Error('The crop preview is not visible');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 20);
  await page.mouse.up();
  await expect(dialog.getByRole('slider', { name: 'Position verticale' })).not.toHaveValue('0.5');
  await expect(dialog.getByRole('button', { name: 'Enregistrer' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await captureProofScreenshot(page, testInfo, 'profile-photo-crop-mobile');
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expectLoadedPhoto(page, `Photo de ${owner.email}`);

  await page.getByRole('button', { name: 'Fermer le profil' }).click();
  await expect(menu).toBeFocused();
  await menu.click();
  await page.getByRole('menuitem', { name: 'Mon profil' }).click();
  await expectLoadedPhoto(page, `Photo de ${owner.email}`);
  await page.keyboard.press('Escape');
  await expect(profile).toBeHidden();
  await expect(menu).toBeFocused();
  await expect(menu.locator('img')).toHaveAttribute('src', /\/api\/profile-photos\/me\?v=/);
  await expect.poll(() => menu.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(256);
  await page.goto(`${LOCAL_WEB_URL}/dashboard/staff/${owner.staffMembershipId}?organization=${owner.organizationId}`);
  const staffPhoto = page.getByRole('main').getByRole('img', { name: /^Photo de / });
  await expect(staffPhoto).toBeVisible();
  await expect.poll(() => staffPhoto.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(256);
  await captureProofScreenshot(page, testInfo, 'profile-photo-staff-mobile');
});

test('the owner saves, replaces and removes the gym logo, and nobody else can', async ({ page, browser, acceptance }) => {
  const { harness } = acceptance;
  const { storage } = acceptance.auth;
  const { organizationId, organizationName } = owner;
  const otherGym = JOURNEY_FIXTURES.multiOrganization.secondaryOrganizationId;
  const gym = `${LOCAL_WEB_URL}/dashboard/gym?organization=${organizationId}`;
  const home = `${LOCAL_WEB_URL}/dashboard?organization=${organizationId}`;
  const logoUrl = `${LOCAL_WEB_URL}/api/profile-photos/organization?organization=${organizationId}`;
  const logo = `Logo de ${organizationName}`;
  const card = page.getByRole('main').getByRole('img', { name: logo, exact: true });
  const sidebar = page.getByRole('complementary', { name: 'Menu latéral' }).getByRole('img', { name: logo, exact: true });
  const dialog = page.getByRole('dialog', { name: 'Ajuster la photo' });
  const expectLogo = async () => {
    for (const image of [card, sidebar]) {
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(256);
    }
  };
  const saveLogo = async () => {
    await choose(page, await phonePhoto(page));
    await dialog.getByRole('slider', { name: 'Zoom' }).press('ArrowRight');
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });
    await expect(page.getByRole('status').filter({ hasText: 'Logo enregistré.' })).toBeVisible();
  };
  const storedLogos = () => [...storage.objects.keys()].filter((name) => name.includes(organizationId) && !/^(?:members|staff)\//.test(name));
  const [before] = harness.queryRows(`SELECT phone, address FROM app.organizations WHERE id = '${organizationId}'`);
  const literal = (value: unknown) => typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : 'NULL';
  harness.adminSql(`
    UPDATE app.organizations SET phone = NULL, address = NULL WHERE id = '${organizationId}';
    UPDATE app.organizations SET logo_version = gen_random_uuid() WHERE id = '${otherGym}';
    UPDATE app.organization_setup_checklists SET hidden = false WHERE organization_id = '${organizationId}';
  `);
  try {
    await page.goto(gym);
    await saveLogo();
    await test.step('the logo shows in Ma salle and in the menu, also after a reload', async () => {
      await expectLogo();
      await page.reload();
      await expectLogo();
    });

    const step = page.getByRole('region', { name: 'Bien démarrer votre salle' }).getByRole('listitem').filter({ hasText: 'Informations de la salle' });
    await test.step('the logo and a phone number complete the setup step', async () => {
      await page.goto(home);
      await expect(step.getByText('À faire', { exact: true })).toBeVisible();
      await page.goto(gym);
      await page.getByLabel('Téléphone (facultatif)', { exact: true }).fill('06 12 34 56 78');
      await page.getByRole('main').getByRole('button', { name: 'Enregistrer', exact: true }).click();
      await expect.poll(() => harness.queryRows(`SELECT phone FROM app.organizations WHERE id = '${organizationId}'`)).toEqual([{ phone: '+212612345678' }]);
      await page.goto(home);
      await expect(step.getByText('Terminé', { exact: true })).toBeVisible();
    });

    await test.step('replacing the logo keeps one stored file', async () => {
      await page.goto(gym);
      const [first] = storedLogos();
      await saveLogo();
      await expectLogo();
      expect(storedLogos()).toHaveLength(1);
      expect(storedLogos()).not.toContain(first);
    });

    await test.step('staff read the logo but cannot change it, and another gym cannot read it', async () => {
      const staff = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
      await signIn(staff, JOURNEY_FIXTURES.manager);
      const send = (method: string, url: string) => staff.evaluate(async ([verb, target]) => (await fetch(target!, {
        method: verb,
        ...(verb === 'PUT' ? { body: new Uint8Array([1]), headers: { 'Content-Type': 'image/png' } } : {}),
      })).status, [method, url]);
      expect(await send('GET', logoUrl)).toBe(200);
      expect(await send('PUT', logoUrl)).toBe(403);
      expect(await send('DELETE', logoUrl)).toBe(403);
      expect(await send('GET', `${LOCAL_WEB_URL}/api/profile-photos/organization?organization=${otherGym}`)).toBe(403);
      await staff.goto(gym);
      await expect(staff.getByRole('heading', { name: 'Ma salle indisponible' })).toBeVisible();
      await expect(staff.getByRole('button', { name: /logo/ })).toHaveCount(0);
      await staff.context().close();
      expect(storedLogos()).toHaveLength(1);
    });

    await page.getByRole('button', { name: 'Supprimer le logo', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Logo supprimé.' })).toBeVisible();
    await expect(page.getByRole('img', { name: logo, exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Ajouter un logo', exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: logo, exact: true })).toHaveCount(0);
    expect(storedLogos()).toEqual([]);
  } finally {
    harness.adminSql(`
      UPDATE app.organizations SET phone = ${literal(before?.phone)}, address = ${literal(before?.address)}, logo_version = NULL WHERE id = '${organizationId}';
      UPDATE app.organizations SET logo_version = NULL WHERE id = '${otherGym}';
      UPDATE app.organization_setup_checklists SET hidden = true WHERE organization_id = '${organizationId}';
    `);
  }
});
