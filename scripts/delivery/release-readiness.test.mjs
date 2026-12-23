import assert from 'node:assert/strict';
import test from 'node:test';

import { PRODUCTION_SECRET_NAMES } from './release-guards.mjs';
import { formatReadiness, readReadiness } from './release-readiness.mjs';

const names = {
  web: ['GYMTRACK_API_PROTECTION_BYPASS_SECRET', 'NEXT_PUBLIC_API_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'NEXT_PUBLIC_SUPABASE_URL'],
  api: ['CORS_ALLOWED_ORIGINS', 'DATABASE_URL', 'MAIL_FROM', 'MAIL_LOGIN_URL', 'RBAC_CUSTOM_ROLE_ACTIONS', 'RESEND_API_KEY',
    'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY', 'SUPABASE_URL'],
};
const site = { id: 'site-1' };
const gym = { id: 'gym-1', status: 'active', sites: [site], cashPinRequired: false };

async function readFake(change = () => {}) {
  const world = {
    env: {
      ...Object.fromEntries(PRODUCTION_SECRET_NAMES.map((name) => [name, `${name}-value`])),
      VERCEL_WEB_PROJECT_ID: 'prj_web', VERCEL_API_PROJECT_ID: 'prj_api', OPS_REPOSITORY: 'owner/ops', BACKUP_PUBLIC_KEY: `age1${'q'.repeat(58)}`,
    },
    autoAssign: false, revisions: { web: 'a'.repeat(40), api: 'a'.repeat(40) }, variables: structuredClone(names), protected: true, down: [],
    accounts: {
      OWNER: { platformAdmin: false, organizations: [{ ...gym, role: 'owner' }] },
      STAFF: { platformAdmin: false, organizations: [{ ...gym, role: 'custom', customRole: { permissions: ['members.read', 'memberships.read'] } }] },
    },
    plans: [{ price: '100.00' }], ops: { private: true }, commits: 200,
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
    if (url.hostname.endsWith('.vercel.app')) {
      const secret = world.env[`VERCEL_${url.hostname.startsWith('api') ? 'API' : 'WEB'}_PROTECTION_BYPASS_SECRET`];
      return new Response('', { status: !world.protected || init.headers['x-vercel-protection-bypass'] === secret ? 200 : 401 });
    }
    if (url.hostname === 'api.github.com') {
      if (url.pathname.endsWith('/commits')) return new Response('', { status: world.commits });
      return Response.json(url.pathname.endsWith('/ops') ? world.ops : []);
    }
    if (url.hostname.endsWith('.supabase.co')) return Response.json({ access_token: JSON.parse(init.body).email.includes('OWNER') ? 'OWNER' : 'STAFF' });
    if (url.pathname === '/v1/me/context') return Response.json(world.accounts[init.headers.Authorization.slice(7)]);
    if (url.pathname === '/membership-plans') return Response.json({ items: world.plans });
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
  assert.deepEqual([...new Set(requests.filter(([method]) => method !== 'GET').map(([, path]) => path))],
    ['jxjdgoleefgdqlfpjsji.supabase.co/auth/v1/token']);
});

for (const [title, name, change, expected] of [
  ['automatic domains are on', 'Vercel projects', (world) => { world.autoAssign = true; }, /must be OFF/],
  ['the live apps differ', 'Vercel projects', (world) => { world.revisions.api = 'b'.repeat(40); }, /different commits/],
  ['a variable is missing', 'Vercel settings', (world) => { world.variables.api.shift(); }, /api CORS_ALLOWED_ORIGINS/],
  ['a mail variable is missing', 'Email settings', (world) => { world.variables.api = world.variables.api.filter((key) => key !== 'RESEND_API_KEY'); }, /api RESEND_API_KEY/],
  ['the deployments are open', 'Vercel protection', (world) => { world.protected = false; }, /open without/],
  ['the database health check fails', 'Live app', (world) => { world.down = ['/health/database']; }, /Not healthy: \S+\/health\/database\./],
  ['staff can do more', 'Test gym', (world) => { world.accounts.STAFF.organizations[0].customRole.permissions.push('payments.collect'); }, /only read access/],
  ['the test gym needs a cash code', 'Test gym', (world) => { world.accounts.OWNER.organizations[0].cashPinRequired = true; }, /cash code/],
  ['an account sees a second gym', 'Test gym', (world) => { world.accounts.OWNER.organizations.push(gym); }, /exactly one active gym/],
  ['the plan is free', 'Test gym', (world) => { world.plans = [{ price: '0.00' }]; }, /one active plan, with a price/],
  ['the alert repository is public', 'Alerts and backup store', (world) => { world.ops.private = false; }, /must be a private/],
  ['the alert repository is empty', 'Alerts and backup store', (world) => { world.commits = 409; }, /at least one commit/],
  ['the private backup key was pasted', 'Alerts and backup store', (world) => { world.env.BACKUP_PUBLIC_KEY = 'AGE-SECRET-KEY-1'; }, /age public key/],
  ['a secret is missing', 'Test gym', (world) => { delete world.env.PROD_SMOKE_STAFF_EMAIL; }, /PROD_SMOKE_STAFF_EMAIL/],
]) {
  test(`the release is not ready when ${title}`, async () => {
    const { failed } = await readFake(change);
    assert.match(failed[name] ?? 'passed', expected);
    const table = formatReadiness({ ready: false, rows: [{ name, passed: false, detail: failed[name] }] });
    assert.match(table, /NOT ready/);
    assert.doesNotMatch(table, /-value/);
  });
}
