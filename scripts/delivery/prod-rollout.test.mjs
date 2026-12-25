import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkPublicHealth,
  computeNextProdTag,
  formatReleaseRecord,
  keepManualPromotion,
  readVercelBaseline,
  readServedDeployment,
  resolveVercelDeployment,
  verifyVercelAlias,
} from './prod-rollout.mjs';

const sha = 'a'.repeat(40);

test('computeNextProdTag increments minor version and stays idempotent for an already-tagged SHA', () => {
  assert.deepEqual(computeNextProdTag([], sha), { tag: 'prod-v1.0.0', created: true });
  assert.deepEqual(
    computeNextProdTag([
      { name: 'prod-v1.0.0', commit: { id: 'b'.repeat(40) } },
      { name: 'prod-v1.2.0', commit: { id: 'c'.repeat(40) } },
      { name: 'v0.1.0', commit: { id: 'd'.repeat(40) } },
    ], sha),
    { tag: 'prod-v1.3.0', created: true },
  );
  assert.deepEqual(
    computeNextProdTag([
      { name: 'prod-v1.3.0', commit: { id: sha } },
    ], sha),
    { tag: 'prod-v1.3.0', created: false },
  );
  assert.throws(() => computeNextProdTag([], 'short'), /40-character/);
});

test('readVercelBaseline enforces autoAssignCustomDomains OFF and zero deploy hooks', async () => {
  const env = {
    VERCEL_TOKEN: 'vtok',
    VERCEL_ORG_ID: 'team_1',
    VERCEL_WEB_PROJECT_ID: 'prj_web',
    VERCEL_API_PROJECT_ID: 'prj_api',
  };
  const makeFetch = (overrides = {}) => async (url) => {
    if (url.includes('/projects/prj_web')) {
      return Response.json({ autoAssignCustomDomains: false, link: { deployHooks: [] }, ...overrides.web });
    }
    if (url.includes('/projects/prj_api')) {
      return Response.json({ autoAssignCustomDomains: false, link: { deployHooks: [] }, ...overrides.api });
    }
    if (url.includes('www.gymtrack.space')) return Response.json({ deploymentId: 'dpl_web_old' });
    if (url.includes('api.gymtrack.space')) return Response.json({ deploymentId: 'dpl_api_old' });
    throw new Error(`Unexpected URL ${url}`);
  };
  const ok = await readVercelBaseline({ env, fetchImpl: makeFetch() });
  assert.deepEqual(ok, {
    webProjectId: 'prj_web',
    apiProjectId: 'prj_api',
    webBaselineId: 'dpl_web_old',
    apiBaselineId: 'dpl_api_old',
  });
  await assert.rejects(
    readVercelBaseline({ env, fetchImpl: makeFetch({ web: { autoAssignCustomDomains: true } }) }),
    /autoAssignCustomDomains must be OFF/,
  );
  await assert.rejects(
    readVercelBaseline({ env, fetchImpl: makeFetch({ api: { link: { deployHooks: [{ id: 'h1' }] } } }) }),
    /deploy hooks/,
  );
});

test('resolveVercelDeployment extracts deployment id and normalized URL', async () => {
  const result = await resolveVercelDeployment({
    url: 'https://staged-api-123.vercel.app',
    env: { VERCEL_TOKEN: 'vtok', VERCEL_ORG_ID: 'team_1' },
    fetchImpl: async (url, { redirect }) => {
      assert.equal(url, 'https://api.vercel.com/v13/deployments/staged-api-123.vercel.app?teamId=team_1');
      assert.equal(redirect, 'error');
      return Response.json({
        id: 'dpl_api_123', url: 'staged-api-123.vercel.app', readyState: 'READY', target: 'production', meta: { gitlabCommitSha: sha },
      });
    },
  });
  assert.deepEqual(result, {
    id: 'dpl_api_123',
    url: 'https://staged-api-123.vercel.app',
    readyState: 'READY',
    target: 'production',
    revision: sha,
  });
});

test('keepManualPromotion turns automatic domain assignment OFF again and fails when Vercel keeps it ON', async () => {
  const env = { VERCEL_TOKEN: 'vtok', VERCEL_ORG_ID: 'team_1' };
  const project = (current, updated) => {
    const methods = [];
    const fetchImpl = async (_url, { method }) => {
      methods.push(method);
      return Response.json({ autoAssignCustomDomains: method === 'PATCH' ? updated : current });
    };
    return { methods, result: keepManualPromotion({ projectId: 'prj_api', env, fetchImpl }) };
  };
  const off = project(false);
  assert.equal(await off.result, false);
  assert.deepEqual(off.methods, ['GET']);
  const on = project(true, false);
  assert.equal(await on.result, true);
  assert.deepEqual(on.methods, ['GET', 'PATCH']);
  await assert.rejects(project(true, true).result, /kept automatic production domain assignment ON/);
});

test('verifyVercelAlias retries until expected deployment serves domain and fails closed on mismatch', async () => {
  const env = { VERCEL_TOKEN: 'vtok', VERCEL_ORG_ID: 'team_1' };
  let calls = 0;
  const ok = await verifyVercelAlias({
    domain: 'api.gymtrack.space',
    expectedId: 'dpl_new',
    env,
    sleep: async () => {},
    maxAttempts: 3,
    fetchImpl: async () => {
      calls += 1;
      return Response.json({ deploymentId: calls < 2 ? 'dpl_old' : 'dpl_new' });
    },
  });
  assert.deepEqual(ok, { domain: 'api.gymtrack.space', deploymentId: 'dpl_new', attempts: 2 });

  await assert.rejects(
    verifyVercelAlias({
      domain: 'www.gymtrack.space',
      expectedId: 'dpl_new',
      env,
      sleep: async () => {},
      maxAttempts: 2,
      fetchImpl: async () => Response.json({ deploymentId: 'dpl_old' }),
    }),
    /serves dpl_old instead of expected dpl_new/,
  );
});

test('checkPublicHealth checks the login page, the access rules and both health addresses, and retries', async () => {
  const healthy = (path) => {
    if (path === '/dashboard/members') return new Response('', { status: 307, headers: { location: '/login?next=1' } });
    return new Response('', { status: path === '/v1/me/context' ? 401 : 200 });
  };
  const check = (respond) => {
    const paths = [];
    const fetchImpl = async (input) => {
      const { pathname } = new URL(input);
      paths.push(pathname);
      return respond(pathname, paths.length) ?? healthy(pathname);
    };
    return { paths, result: checkPublicHealth({ fetchImpl, sleep: async () => {}, attempts: 2 }) };
  };
  const good = check(() => undefined);
  await good.result;
  assert.deepEqual(good.paths, ['/login', '/dashboard/members', '/health', '/health/database', '/v1/me/context']);
  await check((path, count) => (count === 1 ? new Response('', { status: 502 }) : undefined)).result;
  await assert.rejects(check((path) => (path === '/health/database' ? new Response('', { status: 503 }) : undefined)).result, /health\/database returned HTTP 503/);
  await assert.rejects(check((path) => (path === '/v1/me/context' ? new Response('', { status: 200 }) : undefined)).result, /returned HTTP 200, expected 401/);
  for (const location of ['/', '/other?next=/login', 'https://other.example/login']) {
    await assert.rejects(
      check((path) => path === '/dashboard/members' ? new Response('', { status: 307, headers: { location } }) : undefined).result,
      /not sent to the login page/,
    );
  }
});

test("the release record includes the tag and staged deployments", () => {
  const state = {
    tag: 'prod-v1.3.0',
    sha,
    pipelineUrl: 'https://github.com/gymtracksaas/gymsas/actions/runs/1',
    sql: { projectRef: 'jxjdgoleefgdqlfpjsji', from: '20261129023853', throughVersion: '20261205011137', pending: [] },
    vercel: { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a0', stagedWebId: 'dpl_w1', stagedApiId: 'dpl_a1' },
    live: true,
  };

  const record = formatReleaseRecord(state);
  assert.match(record, /prod-v1\.3\.0/);
  assert.match(record, /GitHub Actions workflow run/);
  assert.match(record, /dpl_w1/);
  assert.match(record, /dpl_a1/);
});

test('invalid Vercel inputs fail before making authenticated requests', async () => {
  const env = { VERCEL_TOKEN: 'vtok', VERCEL_ORG_ID: 'team_1' };
  const options = { env, fetchImpl: () => assert.fail('Unexpected Vercel request') };
  await assert.rejects(keepManualPromotion({ ...options, projectId: 'prj_api/env' }), /Invalid Vercel prj_/);
  await assert.rejects(keepManualPromotion({ ...options, projectId: 'prj_api', env: { ...env, VERCEL_ORG_ID: 'team_1&extra=1' } }), /Invalid Vercel organization identifier/);
  await assert.rejects(resolveVercelDeployment({ ...options, id: 'dpl_api/extra' }), /Invalid Vercel dpl_/);
  await assert.rejects(resolveVercelDeployment({ ...options, url: 'https://name@staged.vercel.app' }), /Invalid Vercel hostname/);
  await assert.rejects(readServedDeployment({ ...options, domain: '..' }), /Invalid Vercel hostname/);
});

test('deployment lookup rejects malformed provider IDs and URLs', async () => {
  const env = { VERCEL_TOKEN: 'vtok', VERCEL_ORG_ID: 'team_1' };
  for (const deployment of [
    { id: 'dpl_bad/extra', url: 'staged.vercel.app' },
    { id: 'dpl_valid', url: 'staged.vercel.app/extra' },
  ]) {
    await assert.rejects(
      resolveVercelDeployment({ id: 'dpl_valid', env, fetchImpl: async () => Response.json(deployment) }),
      /Invalid Vercel/,
    );
  }
});
