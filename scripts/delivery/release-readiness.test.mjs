import assert from 'node:assert/strict';
import test from 'node:test';

import { PRODUCTION_SECRET_NAMES } from './release-guards.mjs';
import { formatReadiness, readReadiness } from './release-readiness.mjs';

const names = {
  web: ['GYMTRACK_API_PROTECTION_BYPASS_SECRET', 'NEXT_PUBLIC_API_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'NEXT_PUBLIC_SUPABASE_URL'],
  api: ['CORS_ALLOWED_ORIGINS', 'DATABASE_URL', 'MAIL_FROM', 'MAIL_LOGIN_URL', 'RBAC_CUSTOM_ROLE_ACTIONS', 'RESEND_API_KEY',
    'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY', 'SUPABASE_URL'],
};

async function readFake(change = () => {}) {
  const world = {
    env: {
      ...Object.fromEntries(PRODUCTION_SECRET_NAMES.map((name) => [name, `${name}-value`])),
      VERCEL_WEB_PROJECT_ID: 'prj_web', VERCEL_API_PROJECT_ID: 'prj_api',
    },
    autoAssign: false, revisions: { web: 'a'.repeat(40), api: 'a'.repeat(40) }, variables: structuredClone(names), down: [],
  };
  change(world);
  const requests = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    requests.push([init.method ?? 'GET', url.hostname + url.pathname]);
    const app = url.pathname.includes('api') ? 'api' : 'web';
    if (url.hostname === 'api.vercel.com') {
      if (url.pathname.endsWith('/env')) return Response.json({ envs: world.variables[app].map((key) => ({ key, target: ['production'] })) });
      if (url.pathname.startsWith('/v9/')) return Response.json({ autoAssignCustomDomains: world.autoAssign, link: {} });
      if (url.pathname.startsWith('/v4/')) return Response.json({ deploymentId: `dpl_${app}` });
      return Response.json({ id: `dpl_${app}`, url: `${app}-old.vercel.app`, readyState: 'READY', target: 'production', meta: { githubCommitSha: world.revisions[app] } });
    }
    if (url.pathname === '/dashboard/members') return new Response('', { status: 307, headers: { location: '/login' } });
    if (url.pathname === '/v1/me/context') return new Response('', { status: 401 });
    return new Response('', { status: world.down.includes(url.pathname) ? 503 : 200 });
  };
  const readiness = await readReadiness({
    env: world.env, fetchImpl, run: async () => assert.fail('the runtime check needs the migration history'),
    openSql: () => assert.fail('no database in this test'), manifest: {},
  });
  return { ...readiness, requests, failed: Object.fromEntries(readiness.rows.filter(({ passed }) => !passed).map(({ name, detail }) => [name, detail])) };
}

const databaseRows = ['API database role and clock', 'Database and migrations'];

test('a complete setup passes every check outside the database and changes nothing', async () => {
  const { failed, requests, ready } = await readFake();
  assert.deepEqual(Object.keys(failed).sort(), databaseRows);
  assert.equal(ready, false);
  assert.ok(requests.every(([method]) => method === 'GET'));
});

for (const [title, name, change, expected] of [
  ['automatic domains are on', 'Vercel projects', (world) => { world.autoAssign = true; }, /must be OFF/],
  ['the live apps differ', 'Vercel projects', (world) => { world.revisions.api = 'b'.repeat(40); }, /different commits/],
  ['a variable is missing', 'Vercel settings', (world) => { world.variables.api.shift(); }, /api CORS_ALLOWED_ORIGINS/],
  ['a mail variable is missing', 'Vercel settings', (world) => { world.variables.api = world.variables.api.filter((key) => key !== 'RESEND_API_KEY'); }, /api RESEND_API_KEY/],
  ['the database health check fails', 'Live app', (world) => { world.down = ['/health/database']; }, /health\/database returned HTTP 503/],
  ['a secret is missing', 'API database role and clock', (world) => { delete world.env.PROD_RUNTIME_DATABASE_URL; }, /PROD_RUNTIME_DATABASE_URL/],
]) {
  test(`the release is not ready when ${title}`, async () => {
    const { failed } = await readFake(change);
    assert.match(failed[name] ?? 'passed', expected);
    const table = formatReadiness({ ready: false, rows: [{ name, passed: false, detail: failed[name] }] });
    assert.match(table, /NOT ready/);
    assert.doesNotMatch(table, /-value/);
  });
}
