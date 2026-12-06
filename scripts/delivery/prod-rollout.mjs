import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const gitlabProjectId = '86933795';
const gitlabApiBase = 'https://gitlab.com/api/v4';
const vercelApiBase = 'https://api.vercel.com';
const prodSupabaseUrl = 'https://jxjdgoleefgdqlfpjsji.supabase.co';
const liveWebOrigin = 'https://www.gymtrack.space';
const liveApiOrigin = 'https://api.gymtrack.space';

function requireEnv(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i];
    if (!key.startsWith('--')) throw new Error(`Unexpected argument: ${key}`);
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${key}`);
    flags[key.slice(2)] = value;
    i += 1;
  }
  return flags;
}

export function computeNextProdTag(tags, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Expected a full 40-character commit SHA.');
  const existingForSha = tags.find((entry) => /^prod-v\d+\.\d+\.\d+$/.test(entry.name) && entry.commit?.id === sha);
  if (existingForSha) return { tag: existingForSha.name, created: false };

  let best = { major: 1, minor: -1, patch: 0 };
  for (const entry of tags) {
    const match = /^prod-v(\d+)\.(\d+)\.(\d+)$/.exec(entry.name);
    if (!match) continue;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const patch = Number(match[3]);
    if (major > best.major || (major === best.major && (minor > best.minor || (minor === best.minor && patch > best.patch)))) {
      best = { major, minor, patch };
    }
  }
  const nextMinor = best.minor < 0 ? 0 : best.minor + 1;
  return { tag: `prod-v${best.major}.${nextMinor}.0`, created: true };
}

export async function ensureProdTag({ sha, env = process.env, fetchImpl = fetch }) {
  const token = requireEnv(env, 'GITLAB_RELEASE_TOKEN');
  const headers = { 'PRIVATE-TOKEN': token, Accept: 'application/json' };
  const listRes = await fetchImpl(`${gitlabApiBase}/projects/${gitlabProjectId}/repository/tags?search=prod-v&per_page=100`, { headers });
  if (!listRes.ok) throw new Error(`GitLab tags lookup failed with HTTP ${listRes.status}`);
  const tags = await listRes.json();
  const { tag, created } = computeNextProdTag(tags, sha);
  if (!created) return { tag, sha, created: false };

  const createRes = await fetchImpl(`${gitlabApiBase}/projects/${gitlabProjectId}/repository/tags`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tag_name: tag,
      ref: sha,
      message: `Production release ${tag} (${sha})`,
    }),
  });
  if (!createRes.ok) throw new Error(`GitLab tag creation failed with HTTP ${createRes.status}`);
  return { tag, sha, created: true };
}

async function vercelJson(path, { token, fetchImpl }) {
  const res = await fetchImpl(`${vercelApiBase}${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Vercel API ${path} failed with HTTP ${res.status}`);
  return res.json();
}

export async function readVercelBaseline({ env = process.env, fetchImpl = fetch }) {
  const token = requireEnv(env, 'VERCEL_TOKEN');
  const teamId = requireEnv(env, 'VERCEL_ORG_ID');
  const webProjectId = requireEnv(env, 'VERCEL_WEB_PROJECT_ID');
  const apiProjectId = requireEnv(env, 'VERCEL_API_PROJECT_ID');

  const [webProject, apiProject, webAlias, apiAlias] = await Promise.all([
    vercelJson(`/v9/projects/${webProjectId}?teamId=${teamId}`, { token, fetchImpl }),
    vercelJson(`/v9/projects/${apiProjectId}?teamId=${teamId}`, { token, fetchImpl }),
    vercelJson(`/v4/aliases/www.gymtrack.space?teamId=${teamId}`, { token, fetchImpl }),
    vercelJson(`/v4/aliases/api.gymtrack.space?teamId=${teamId}`, { token, fetchImpl }),
  ]);

  if (webProject.autoAssignCustomDomains !== false || apiProject.autoAssignCustomDomains !== false) {
    throw new Error('Vercel autoAssignCustomDomains must be OFF on both web and API projects.');
  }
  const webHooks = webProject.link?.deployHooks ?? [];
  const apiHooks = apiProject.link?.deployHooks ?? [];
  if (webHooks.length > 0 || apiHooks.length > 0) {
    throw new Error('Vercel projects must not have competing deploy hooks configured.');
  }

  return {
    webProjectId,
    apiProjectId,
    webBaselineId: webAlias.deploymentId,
    apiBaselineId: apiAlias.deploymentId,
  };
}

export async function resolveVercelDeployment({ url, env = process.env, fetchImpl = fetch }) {
  const token = requireEnv(env, 'VERCEL_TOKEN');
  const teamId = requireEnv(env, 'VERCEL_ORG_ID');
  const host = new URL(url.startsWith('http') ? url : `https://${url}`).host;
  const deployment = await vercelJson(`/v13/deployments/${encodeURIComponent(host)}?teamId=${teamId}`, { token, fetchImpl });
  if (!deployment.id) throw new Error(`Vercel deployment lookup for ${host} returned no id.`);
  return {
    id: deployment.id,
    url: `https://${deployment.url ?? host}`,
    readyState: deployment.readyState ?? null,
  };
}

export async function verifyVercelAlias({
  domain,
  expectedId,
  env = process.env,
  fetchImpl = fetch,
  sleep = delay,
  maxAttempts = 12,
  delayMs = 5_000,
}) {
  const token = requireEnv(env, 'VERCEL_TOKEN');
  const teamId = requireEnv(env, 'VERCEL_ORG_ID');
  let lastId = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const alias = await vercelJson(`/v4/aliases/${encodeURIComponent(domain)}?teamId=${teamId}`, { token, fetchImpl });
    lastId = alias.deploymentId ?? null;
    if (lastId === expectedId) {
      return { domain, deploymentId: lastId, attempts: attempt };
    }
    if (attempt < maxAttempts) await sleep(delayMs);
  }
  throw new Error(`Domain ${domain} serves ${lastId ?? 'none'} instead of expected ${expectedId}.`);
}

async function assertHttpStatus(fetchImpl, url, expected, headers = {}) {
  const res = await fetchImpl(url, { redirect: 'manual', headers });
  if (!expected.includes(res.status)) {
    throw new Error(`GET ${url} returned HTTP ${res.status}, expected ${expected.join('/')}.`);
  }
  return res;
}

export async function runProdSmoke({
  mode,
  webUrl,
  apiUrl,
  tag = 'prod',
  env = process.env,
  fetchImpl = fetch,
}) {
  if (mode !== 'staged' && mode !== 'live') {
    throw new Error('Smoke mode must be staged or live.');
  }
  const email = requireEnv(env, 'PROD_SMOKE_OWNER_EMAIL');
  const password = requireEnv(env, 'PROD_SMOKE_OWNER_PASSWORD');
  const supabaseKey = requireEnv(env, 'PROD_SUPABASE_PUBLISHABLE_KEY');
  const resolvedWeb = (mode === 'live' ? liveWebOrigin : webUrl ?? '').replace(/\/$/, '');
  const resolvedApi = (mode === 'live' ? liveApiOrigin : apiUrl ?? '').replace(/\/$/, '');
  if (!resolvedWeb || !resolvedApi) throw new Error('Staged smoke requires --web-url and --api-url.');

  const webHeaders = {};
  const apiHeaders = {};
  if (mode === 'staged') {
    webHeaders['x-vercel-protection-bypass'] = requireEnv(env, 'VERCEL_WEB_PROTECTION_BYPASS_SECRET');
    apiHeaders['x-vercel-protection-bypass'] = requireEnv(env, 'VERCEL_API_PROTECTION_BYPASS_SECRET');
    await assertHttpStatus(fetchImpl, `${resolvedWeb}/`, [302, 401, 403]);
    await assertHttpStatus(fetchImpl, `${resolvedApi}/health`, [302, 401, 403]);
  }

  await assertHttpStatus(fetchImpl, `${resolvedWeb}/`, [200], webHeaders);
  const membersRedirect = await assertHttpStatus(fetchImpl, `${resolvedWeb}/dashboard/members`, [307], webHeaders);
  const location = membersRedirect.headers.get('location') ?? '';
  if (!location.includes('/login')) {
    throw new Error(`Expected /dashboard/members redirect to /login, got "${location}".`);
  }
  await assertHttpStatus(fetchImpl, `${resolvedApi}/health`, [200], apiHeaders);
  await assertHttpStatus(fetchImpl, `${resolvedApi}/health/database`, [200], apiHeaders);
  await assertHttpStatus(fetchImpl, `${resolvedApi}/v1/me/context`, [401], apiHeaders);

  const authRes = await fetchImpl(`${prodSupabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: supabaseKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!authRes.ok) throw new Error(`PROD smoke owner sign-in failed with HTTP ${authRes.status}.`);
  const authBody = await authRes.json();
  const accessToken = authBody.access_token;
  if (!accessToken) throw new Error('PROD smoke owner sign-in returned no access token.');

  const authHeaders = { ...apiHeaders, Authorization: `Bearer ${accessToken}` };
  const ctxRes = await fetchImpl(`${resolvedApi}/v1/me/context`, { headers: authHeaders });
  if (!ctxRes.ok) throw new Error(`Authenticated /v1/me/context failed with HTTP ${ctxRes.status}.`);
  const ctx = await ctxRes.json();
  if (ctx.platformAdmin) throw new Error('Smoke account must not be a platform admin.');
  const org = (ctx.organizations ?? []).find((entry) => entry.status === 'active' && Array.isArray(entry.sites) && entry.sites.length > 0);
  if (!org) throw new Error('Smoke account has no active organization with a site.');
  const site = org.sites[0];

  const suffix = randomUUID().slice(0, 8);
  const lastName = `Smoke${mode === 'staged' ? 'Staged' : 'Live'}${suffix}`;
  const orgHeaders = { ...authHeaders, 'x-organization-id': org.id, 'Content-Type': 'application/json' };
  const createRes = await fetchImpl(`${resolvedApi}/v1/members`, {
    method: 'POST',
    headers: orgHeaders,
    body: JSON.stringify({ siteId: site.id, firstName: 'CI', lastName }),
  });
  if (createRes.status !== 201) throw new Error(`Synthetic member create failed with HTTP ${createRes.status}.`);
  const created = await createRes.json();
  const memberId = created.id ?? created.member?.id;
  if (!memberId) throw new Error('Synthetic member create response missing id.');

  const detailRes = await fetchImpl(`${resolvedApi}/v1/members/${memberId}`, { headers: orgHeaders });
  if (!detailRes.ok) throw new Error(`Synthetic member detail reload failed with HTTP ${detailRes.status}.`);
  const listRes = await fetchImpl(
    `${resolvedApi}/v1/members?siteId=${encodeURIComponent(site.id)}&search=${encodeURIComponent(lastName)}`,
    { headers: orgHeaders },
  );
  if (!listRes.ok) throw new Error(`Synthetic member list lookup failed with HTTP ${listRes.status}.`);
  const listBody = await listRes.json();
  const items = Array.isArray(listBody) ? listBody : (listBody.items ?? listBody.data ?? []);
  if (!items.some((entry) => entry.id === memberId)) {
    throw new Error(`Synthetic member ${memberId} was not returned by member list search.`);
  }

  return {
    mode,
    tag,
    webUrl: resolvedWeb,
    apiUrl: resolvedApi,
    organizationId: org.id,
    siteId: site.id,
    memberId,
    syntheticLabel: `CI ${lastName}`,
    passed: true,
  };
}

export function formatReleaseRecord(state) {
  const pendingSummary = state.sql?.pending?.length
    ? state.sql.pending.map((entry) => `${entry.name} (${entry.checksum})`).join(', ')
    : 'None (already at boundary)';
  return [
    `# Gymtrack production ${state.tag}`,
    '',
    '## 1. Release identity',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Release tag | \`${state.tag}\` |`,
    `| Merged \`main\` SHA | \`${state.sha}\` |`,
    `| CircleCI pipeline | ${state.pipelineUrl ?? 'N/A'} |`,
    `| Operator / publisher | CircleCI protected \`main\` rollout |`,
    '',
    '## 2. Database',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Verified PROD project | \`${state.sql?.projectRef ?? 'jxjdgoleefgdqlfpjsji'}\` |`,
    `| Starting ledger head | \`${state.sql?.from ?? 'unknown'}\` |`,
    `| Applied boundary | \`${state.sql?.throughVersion ?? 'unknown'}\` |`,
    `| Pending SQL applied | ${pendingSummary} |`,
    `| Receipt | \`${state.sql?.receipt ?? 'N/A (0 pending)'}\` |`,
    `| Restricted runtime verification | Passed (\`verify-api-runtime.mjs --catalog-version=${state.sql?.throughVersion ?? ''}\`) |`,
    '',
    '## 3. Vercel deployments & domains',
    '',
    '| Surface | Baseline ID | Staged & Promoted ID |',
    '|---|---|---|',
    `| Web (\`www.gymtrack.space\`) | \`${state.vercel?.webBaselineId ?? 'unknown'}\` | \`${state.vercel?.stagedWebId ?? 'unknown'}\` |`,
    `| API (\`api.gymtrack.space\`) | \`${state.vercel?.apiBaselineId ?? 'unknown'}\` | \`${state.vercel?.stagedApiId ?? 'unknown'}\` |`,
    '',
    '## 4. Verification',
    '',
    `- Staged smoke: ${state.stagedSmoke?.passed ? `PASSED (member \`${state.stagedSmoke.memberId}\`)` : 'NOT RECORDED'}`,
    `- Live public & authenticated smoke: ${state.liveSmoke?.passed ? `PASSED (member \`${state.liveSmoke.memberId}\`)` : 'NOT RECORDED'}`,
    `- Decision: **complete** (${new Date().toISOString()})`,
  ].join('\n');
}

export async function publishGitLabRelease({ stateFile, env = process.env, fetchImpl = fetch }) {
  const token = requireEnv(env, 'GITLAB_RELEASE_TOKEN');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const description = formatReleaseRecord(state);
  const headers = { 'PRIVATE-TOKEN': token, 'Content-Type': 'application/json', Accept: 'application/json' };
  const payload = JSON.stringify({
    name: `Gymtrack production ${state.tag}`,
    tag_name: state.tag,
    description,
  });

  const createRes = await fetchImpl(`${gitlabApiBase}/projects/${gitlabProjectId}/releases`, {
    method: 'POST',
    headers,
    body: payload,
  });
  if (createRes.ok) return { tag: state.tag, action: 'created' };
  if (createRes.status === 409) {
    const updateRes = await fetchImpl(
      `${gitlabApiBase}/projects/${gitlabProjectId}/releases/${encodeURIComponent(state.tag)}`,
      { method: 'PUT', headers, body: JSON.stringify({ name: `Gymtrack production ${state.tag}`, description }) },
    );
    if (!updateRes.ok) throw new Error(`GitLab release update failed with HTTP ${updateRes.status}`);
    return { tag: state.tag, action: 'updated' };
  }
  throw new Error(`GitLab release creation failed with HTTP ${createRes.status}`);
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);
  switch (command) {
    case 'next-tag':
      return ensureProdTag({ sha: flags.sha, ...deps });
    case 'vercel-baseline':
      return readVercelBaseline(deps);
    case 'vercel-deployment':
      return resolveVercelDeployment({ url: flags.url, ...deps });
    case 'vercel-verify-alias':
      return verifyVercelAlias({ domain: flags.domain, expectedId: flags['expected-id'], ...deps });
    case 'smoke':
      return runProdSmoke({
        mode: flags.mode,
        webUrl: flags['web-url'],
        apiUrl: flags['api-url'],
        tag: flags.tag,
        ...deps,
      });
    case 'publish-release':
      return publishGitLabRelease({ stateFile: flags['state-file'], ...deps });
    default:
      throw new Error('Usage: prod-rollout.mjs <next-tag|vercel-baseline|vercel-verify-alias|smoke|publish-release> [flags]');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await main();
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error?.message ?? 'Production rollout step failed.');
    process.exitCode = 1;
  }
}
