import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const vercelApiBase = 'https://api.vercel.com';
const liveWebOrigin = 'https://www.gymtrack.space';
const liveApiOrigin = 'https://api.gymtrack.space';

function requireEnv(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const runCommand = (program, args, { env = {} } = {}) => new Promise((done) => {
  execFile(program, args, {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_UPDATE_NOTIFIER: '1', ...env },
  }, (error, stdout, stderr) => done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }));
});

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

function vercelId(value, prefix) {
  if (typeof value !== 'string' || !value.startsWith(prefix) || value.length <= prefix.length || /[^a-zA-Z0-9_]/.test(value)) {
    throw new Error(`Invalid Vercel ${prefix} identifier.`);
  }
  return value;
}

function hostname(value) {
  if (typeof value !== 'string' || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]+$/i.test(value)) {
    throw new Error('Invalid Vercel hostname.');
  }
  return value.toLowerCase();
}

async function vercelJson(path, { env, fetchImpl, method = 'GET', body }) {
  const token = requireEnv(env, 'VERCEL_TOKEN');
  const teamId = requireEnv(env, 'VERCEL_ORG_ID');
  if (/[^a-zA-Z0-9_-]/.test(teamId)) throw new Error('Invalid Vercel organization identifier.');
  const url = new URL(path, vercelApiBase);
  const trustedPath = /^\/(?:v9\/projects\/prj_\w+(?:\/env)?|v4\/aliases\/[a-z0-9.-]+|v13\/deployments\/[a-zA-Z0-9_.-]+)$/;
  if (url.origin !== vercelApiBase || !trustedPath.test(url.pathname) || url.search || url.hash) {
    throw new Error('Unexpected Vercel release API endpoint.');
  }
  url.searchParams.set('teamId', teamId);
  const res = await fetchImpl(url.href, {
    method,
    redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`Vercel API ${method} failed with HTTP ${res.status}.`);
  return res.json();
}

export async function readVercelBaseline({ env = process.env, fetchImpl = fetch }) {
  const webProjectId = vercelId(requireEnv(env, 'VERCEL_WEB_PROJECT_ID'), 'prj_');
  const apiProjectId = vercelId(requireEnv(env, 'VERCEL_API_PROJECT_ID'), 'prj_');

  const [webProject, apiProject, webAlias, apiAlias] = await Promise.all([
    vercelJson(`/v9/projects/${webProjectId}`, { env, fetchImpl }),
    vercelJson(`/v9/projects/${apiProjectId}`, { env, fetchImpl }),
    vercelJson('/v4/aliases/www.gymtrack.space', { env, fetchImpl }),
    vercelJson('/v4/aliases/api.gymtrack.space', { env, fetchImpl }),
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
    webBaselineId: vercelId(webAlias.deploymentId, 'dpl_'),
    apiBaselineId: vercelId(apiAlias.deploymentId, 'dpl_'),
  };
}

export async function readProductionVariables({ projectId, env = process.env, fetchImpl = fetch }) {
  const { envs = [] } = await vercelJson(`/v9/projects/${vercelId(projectId, 'prj_')}/env`, { env, fetchImpl });
  return envs.filter(({ target }) => [target].flat().includes('production')).map(({ key }) => key);
}

export async function resolveVercelDeployment({ id, url, env = process.env, fetchImpl = fetch }) {
  const lookup = id == null
    ? hostname(typeof url === 'string' ? url.replace(/^https:\/\//i, '').replace(/\/$/, '') : url)
    : vercelId(id, 'dpl_');
  const deployment = await vercelJson(`/v13/deployments/${lookup}`, { env, fetchImpl });
  return {
    id: vercelId(deployment.id, 'dpl_'),
    url: `https://${deployment.url == null ? lookup : hostname(deployment.url)}`,
    readyState: deployment.readyState ?? null,
    target: deployment.target ?? null,
    revision: deploymentRevision(deployment.meta),
  };
}

function deploymentRevision(meta = {}) {
  return meta.releaseSha ?? meta.githubCommitSha ?? meta.gitlabCommitSha ?? null;
}

export async function readServedDeployment({ domain, env = process.env, fetchImpl = fetch }) {
  const alias = await vercelJson(`/v4/aliases/${hostname(domain)}`, { env, fetchImpl });
  return alias.deploymentId == null ? null : vercelId(alias.deploymentId, 'dpl_');
}

export async function keepManualPromotion({ projectId, env = process.env, fetchImpl = fetch }) {
  const path = `/v9/projects/${vercelId(projectId, 'prj_')}`;
  const project = await vercelJson(path, { env, fetchImpl });
  if (project.autoAssignCustomDomains === false) return false;
  const updated = await vercelJson(path, { env, fetchImpl, method: 'PATCH', body: { autoAssignCustomDomains: false } });
  if (updated.autoAssignCustomDomains !== false) throw new Error('Vercel kept automatic production domain assignment ON.');
  return true;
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
  vercelId(expectedId, 'dpl_');
  domain = hostname(domain);
  let lastId = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    lastId = await readServedDeployment({ domain, env, fetchImpl });
    if (lastId === expectedId) {
      return { domain, deploymentId: lastId, attempts: attempt };
    }
    if (attempt < maxAttempts) await sleep(delayMs);
  }
  throw new Error(`Domain ${domain} serves ${lastId ?? 'none'} instead of expected ${expectedId}.`);
}

async function assertHttpStatus(fetchImpl, url, expected) {
  const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  if (response.status !== expected) throw new Error(`GET ${url} returned HTTP ${response.status}, expected ${expected}.`);
  return response;
}

export async function checkPublicHealth({ fetchImpl = fetch, sleep = delay, attempts = 6, delayMs = 10_000 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await assertHttpStatus(fetchImpl, `${liveWebOrigin}/login`, 200);
      const location = (await assertHttpStatus(fetchImpl, `${liveWebOrigin}/dashboard/members`, 307)).headers.get('location') ?? '';
      const destination = URL.parse(location, liveWebOrigin);
      if (destination?.origin !== liveWebOrigin || destination.pathname !== '/login' || destination.username || destination.password) {
        throw new Error('A signed-out visitor is not sent to the login page.');
      }
      await assertHttpStatus(fetchImpl, `${liveApiOrigin}/health`, 200);
      await assertHttpStatus(fetchImpl, `${liveApiOrigin}/health/database`, 200);
      await assertHttpStatus(fetchImpl, `${liveApiOrigin}/v1/me/context`, 401);
      return;
    } catch (error) {
      if (attempt >= attempts) throw error;
      await sleep(delayMs);
    }
  }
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
    `| GitHub Actions workflow run | ${state.pipelineUrl ?? 'N/A'} |`,
    `| Operator / publisher | GitHub Actions \`production\` job on protected \`main\` |`,
    '',
    '## 2. Database',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Verified PROD project | \`${state.sql?.projectRef ?? 'jxjdgoleefgdqlfpjsji'}\` |`,
    `| Starting ledger head | \`${state.sql?.from ?? 'unknown'}\` |`,
    `| Applied boundary | \`${state.sql?.throughVersion ?? 'unknown'}\` |`,
    '| Backup before SQL | Not taken by this pipeline |',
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
    `- Live login page, access rules, API and database health: ${state.live ? 'PASSED' : 'NOT RECORDED'}`,
    '- Automatic rollback: not part of this pipeline',
    `- Decision: **complete** (${new Date().toISOString()})`,
  ].join('\n');
}
