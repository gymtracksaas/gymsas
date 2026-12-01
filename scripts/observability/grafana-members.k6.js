import { check } from 'k6';
import { browser } from 'k6/browser';
import http from 'k6/http';
import secrets from 'k6/secrets';

export const options = {
  scenarios: {
    members: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: 1,
      options: { browser: { type: 'chromium' } },
    },
  },
  thresholds: { checks: ['rate==1'] },
};

async function addVercelCookies(context, web, secretName) {
  const token = await secrets.get(secretName);
  const response = http.get(`${web}/login`, {
    redirects: 0,
    timeout: '10s',
    headers: {
      'x-vercel-protection-bypass': token,
      'x-vercel-set-bypass-cookie': 'true',
    },
  });
  const cookies = Object.values(response.cookies).flat();
  if (response.status < 300 || response.status >= 400 || !cookies.length) {
    throw new Error('Vercel did not issue a deployment bypass cookie.');
  }
  await context.addCookies(cookies.map(({ name, value }) => ({
    name, value, url: web, secure: true, httpOnly: true,
  })));
}

export default async function () {
  const { environment, web, bypassSecret } = JSON.parse('__GYMTRACK_TARGET__');
  const loginSecret = `gymtrack-${environment}-members`;
  const context = await browser.newContext();
  let stage = 'initializing browser';
  let passed = false;
  try {
    if (bypassSecret) {
      stage = 'opening the protected DEV deployment';
      await addVercelCookies(context, web, bypassSecret);
    }
    stage = 'signing in as the synthetic account';
    const email = await secrets.get(`${loginSecret}-email`);
    const password = await secrets.get(`${loginSecret}-password`);
    const page = await context.newPage();
    await page.goto(`${web}/login`, { waitUntil: 'domcontentloaded' });
    if (page.url().split('?')[0] !== `${web}/login`) {
      throw new Error('Gymtrack sign-in page redirected unexpectedly.');
    }
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(/\/dashboard(?:[/?#]|$)/, { waitUntil: 'domcontentloaded' });
    stage = 'loading Members';
    await page.goto(`${web}/dashboard/members`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Search members', { exact: true }).waitFor({ state: 'visible' });
    passed = true;
  } catch {
    console.error(`Gymtrack browser check failed while ${stage}.`);
  } finally {
    check(passed, { 'signed in and loaded Members': (result) => result });
    await context.close();
  }
}
