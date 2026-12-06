import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  computeNextProdTag,
  ensureProdTag,
  formatReleaseRecord,
  publishGitLabRelease,
  readVercelBaseline,
  resolveVercelDeployment,
  runProdSmoke,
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

test('ensureProdTag creates annotated tag via GitLab API when not already tagged', async () => {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
    if ((init.method ?? 'GET') === 'GET') {
      return Response.json([{ name: 'prod-v1.2.0', commit: { id: 'b'.repeat(40) } }]);
    }
    return Response.json({ name: 'prod-v1.3.0' }, { status: 201 });
  };
  const result = await ensureProdTag({ sha, env: { GITLAB_RELEASE_TOKEN: 'tok' }, fetchImpl });
  assert.deepEqual(result, { tag: 'prod-v1.3.0', sha, created: true });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].method, 'POST');
  assert.equal(requests[1].body.tag_name, 'prod-v1.3.0');
  assert.equal(requests[1].body.ref, sha);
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
    fetchImpl: async () => Response.json({ id: 'dpl_api_123', url: 'staged-api-123.vercel.app', readyState: 'READY' }),
  });
  assert.deepEqual(result, {
    id: 'dpl_api_123',
    url: 'https://staged-api-123.vercel.app',
    readyState: 'READY',
  });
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

test('runProdSmoke verifies staged protection, public boundaries, and synthetic member lifecycle', async () => {
  const env = {
    PROD_SMOKE_OWNER_EMAIL: 'owner@example.com',
    PROD_SMOKE_OWNER_PASSWORD: 'secret-password',
    PROD_SUPABASE_PUBLISHABLE_KEY: 'sb_pub',
    VERCEL_WEB_PROTECTION_BYPASS_SECRET: 'web_bypass',
    VERCEL_API_PROTECTION_BYPASS_SECRET: 'api_bypass',
  };
  let createdMember = null;
  const fetchImpl = async (url, init = {}) => {
    const headers = init.headers ?? {};
    if (url === 'https://staged-web.vercel.app/') {
      return new Response('', { status: headers['x-vercel-protection-bypass'] === 'web_bypass' ? 200 : 302 });
    }
    if (url === 'https://staged-web.vercel.app/dashboard/members') {
      return new Response('', { status: 307, headers: { location: '/login' } });
    }
    if (url === 'https://staged-api.vercel.app/health') {
      return new Response('ok', { status: headers['x-vercel-protection-bypass'] === 'api_bypass' ? 200 : 302 });
    }
    if (url === 'https://staged-api.vercel.app/health/database') {
      return new Response('ok', { status: 200 });
    }
    if (url === 'https://staged-api.vercel.app/v1/me/context') {
      if (!headers.Authorization) return new Response('', { status: 401 });
      return Response.json({
        platformAdmin: false,
        organizations: [{ id: 'org-1', status: 'active', sites: [{ id: 'site-1', name: 'Main' }] }],
      });
    }
    if (url.includes('/auth/v1/token')) {
      return Response.json({ access_token: 'jwt-1' });
    }
    if (url === 'https://staged-api.vercel.app/v1/members' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      createdMember = { id: 'mem-1', ...body };
      return Response.json(createdMember, { status: 201 });
    }
    if (url === 'https://staged-api.vercel.app/v1/members/mem-1') {
      return Response.json(createdMember);
    }
    if (url.startsWith('https://staged-api.vercel.app/v1/members?siteId=site-1')) {
      return Response.json({ items: [createdMember] });
    }
    throw new Error(`Unexpected request ${init.method ?? 'GET'} ${url}`);
  };

  const result = await runProdSmoke({
    mode: 'staged',
    webUrl: 'https://staged-web.vercel.app',
    apiUrl: 'https://staged-api.vercel.app',
    tag: 'prod-v1.3.0',
    env,
    fetchImpl,
  });
  assert.equal(result.passed, true);
  assert.equal(result.memberId, 'mem-1');
  assert.equal(result.organizationId, 'org-1');
  assert.equal(result.siteId, 'site-1');
});

test('publishGitLabRelease creates or updates the GitLab Release with a secret-free record', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gymtrack-rel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateFile = join(dir, 'release.json');
  const state = {
    tag: 'prod-v1.3.0',
    sha,
    pipelineUrl: 'https://app.circleci.com/pipelines/1',
    sql: { projectRef: 'jxjdgoleefgdqlfpjsji', from: '20261129023853', throughVersion: '20261205011137', pending: [] },
    vercel: { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a0', stagedWebId: 'dpl_w1', stagedApiId: 'dpl_a1' },
    stagedSmoke: { passed: true, memberId: 'mem-staged' },
    liveSmoke: { passed: true, memberId: 'mem-live' },
  };
  writeFileSync(stateFile, JSON.stringify(state));

  const record = formatReleaseRecord(state);
  assert.match(record, /prod-v1\.3\.0/);
  assert.match(record, /dpl_w1/);
  assert.match(record, /dpl_a1/);

  const created = await publishGitLabRelease({
    stateFile,
    env: { GITLAB_RELEASE_TOKEN: 'tok' },
    fetchImpl: async () => Response.json({ tag_name: 'prod-v1.3.0' }, { status: 201 }),
  });
  assert.deepEqual(created, { tag: 'prod-v1.3.0', action: 'created' });

  const updated = await publishGitLabRelease({
    stateFile,
    env: { GITLAB_RELEASE_TOKEN: 'tok' },
    fetchImpl: async (_url, init) => {
      if (init.method === 'POST') return new Response('', { status: 409 });
      return Response.json({ tag_name: 'prod-v1.3.0' }, { status: 200 });
    },
  });
  assert.deepEqual(updated, { tag: 'prod-v1.3.0', action: 'updated' });
});
