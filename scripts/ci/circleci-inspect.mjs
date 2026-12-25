import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import {
  assertCircleCiEvidence,
  requiredJobsByWorkflow,
  requiredJobsForWorkflow,
} from './circleci-evidence.mjs';
import { runTrustedProcess, trustedPath } from './trusted-process.mjs';

export const CIRCLE_API_V2 = 'https://circleci.com/api/v2/';
export const CIRCLE_API_V1 = 'https://circleci.com/api/v1.1/';
const REQUEST_TIMEOUT_MS = 15000;

function git(cwd, args, input) {
  return runTrustedProcess('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  }).trim();
}

function requireCommitSha(sha) {
  if (typeof sha !== 'string' || sha.length !== 40 || !/^[0-9a-f]{40}$/i.test(sha)) {
    throw new Error('Expected a full Git commit SHA.');
  }
  return sha;
}

export function verifiedCommitSha(cwd, sha) {
  const requested = requireCommitSha(sha).toLowerCase();
  const [objectId, type] = git(cwd, [
    'cat-file', '--batch-check=%(objectname) %(objecttype)',
  ], `${requested}\n`).split(' ');
  if (type !== 'commit' || objectId !== requested) {
    throw new Error('CircleCI evidence SHA must identify a local Git commit.');
  }
  return objectId;
}

export function primaryCheckoutRoot(cwd = process.cwd()) {
  try {
    const commonDir = git(cwd, ['rev-parse', '--git-common-dir']);
    return resolve(cwd, commonDir, '..');
  } catch {
    return resolve(cwd);
  }
}

export function loadEnvFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Expected a regular env file.');
    return parseEnv(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

function selectEnvFile(cwd, checkoutRoot, envFile) {
  const requested = resolve(cwd, envFile);
  for (const root of new Set([resolve(cwd), checkoutRoot])) {
    const entry = readdirSync(root, { withFileTypes: true })
      .find(item => item.isFile() && join(root, item.name) === requested);
    if (entry) return join(root, entry.name);
  }
  return null;
}

export function discoverCircleConfig(env = process.env, options = {}) {
  const cwd = options.cwd || process.cwd();
  const checkoutRoot = primaryCheckoutRoot(cwd);
  let envFilePath = null;
  let fileValues = null;
  try {
    envFilePath = options.envFile
      ? selectEnvFile(cwd, checkoutRoot, options.envFile)
      : join(checkoutRoot, '.env.dev');
    if (envFilePath) fileValues = loadEnvFile(envFilePath);
  } catch {
    fileValues = null;
  }
  const token = env?.CIRCLE_TOKEN || fileValues?.CIRCLE_TOKEN || null;
  const source = env?.CIRCLE_TOKEN ? 'env' : fileValues?.CIRCLE_TOKEN ? 'env-file' : null;
  const projectSlug =
    options.projectSlug || env?.CIRCLE_PROJECT_SLUG || fileValues?.CIRCLE_PROJECT_SLUG || null;
  return { token, source, path: envFilePath, projectSlug };
}

export function discoverCircleToken(env = process.env, options = {}) {
  const { token, source, path } = discoverCircleConfig(env, options);
  return { token, source, path };
}

export function pipelineSha(pipeline) {
  if (!pipeline || typeof pipeline !== 'object') return null;
  return (
    pipeline.vcs?.revision ??
    pipeline.trigger_parameters?.gitlab?.checkout_sha ??
    pipeline.trigger_parameters?.gitlab?.commit_sha ??
    null
  );
}

export function pipelineRef(pipeline) {
  if (!pipeline || typeof pipeline !== 'object') return null;
  return pipeline.vcs?.branch ?? pipeline.trigger_parameters?.gitlab?.ref ?? null;
}

export function shaMatchesPipeline(pipeline, sha) {
  if (!pipeline || !sha) return false;
  const candidates = [
    pipeline.vcs?.revision,
    pipeline.trigger_parameters?.gitlab?.checkout_sha,
    pipeline.trigger_parameters?.gitlab?.commit_sha,
  ];
  const needle = String(sha).toLowerCase();
  return candidates.some((value) => typeof value === 'string' && value.toLowerCase() === needle);
}

export function redactSecrets(text, secrets = []) {
  let output = String(text ?? '');
  for (const secret of secrets) {
    if (secret) output = output.split(String(secret)).join('[REDACTED]');
  }
  output = output.replace(/(\/presigned\/[^\s?"'<>}]+\?)[^\s"'<>}]+/gi, '$1[REDACTED]');
  output = output.replace(
    /([?&](?:x-amz-signature|x-amz-credential|x-amz-security-token|x-amz-signedheaders|x-goog-signature|x-goog-credential|x-goog-signedheaders|awsaccesskeyid|key-pair-id|signature|sig|googleaccessid|token|access_token|refresh_token|api_key|apikey|policy|expires|key))=[^&\s"'<>}#]+/gi,
    '$1=[REDACTED]',
  );
  output = output.replace(/(?<![a-z\d+.-])([\d+.-]*[a-z][a-z\d+.-]*:\/\/)[^/\s:@]+:[^/\s:@]+@/gi, '$1[REDACTED]:[REDACTED]@');
  output = output.replace(
    /(["']?(?:authorization|token|access_token|refresh_token|private[-_]?token|password|secret|api[-_]?key|circle[-_]?token)["']?\s*[:=]\s*)"(?:\\.|[^"\\])*"/gi,
    '$1"[REDACTED]"',
  );
  output = output.replace(
    /(["']?(?:authorization|token|access_token|refresh_token|private[-_]?token|password|secret|api[-_]?key|circle[-_]?token)["']?\s*[:=]\s*)'(?:\\.|[^'\\])*'/gi,
    "$1'[REDACTED]'",
  );
  output = output.replace(/(["']?authorization["']?\s*:\s*)(?:[a-z]+\s+)?[^\s,;"'\r\n]+/gi, '$1[REDACTED]');
  output = output.replace(
    /(["']?(?:token|access_token|refresh_token|private[-_]?token|password|secret|api[-_]?key|circle[-_]?token)["']?\s*[:=]\s*["']?)([^"'\s,&}\r\n]+)/gi,
    '$1[REDACTED]',
  );
  return output;
}

export function redactToken(text, token) {
  return redactSecrets(text, [token]);
}

export function encodeProjectSlugPath(slug) {
  const segments = String(slug ?? '')
    .split('/')
    .filter(Boolean);
  if (segments.length !== 3) throw new Error(`Invalid CircleCI project slug: ${slug}`);
  return segments.map((segment) => encodeURIComponent(segment)).join('/');
}

export function parseActionOutput(rawText) {
  const text = String(rawText ?? '');
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed.map((entry) => (typeof entry?.message === 'string' ? entry.message : '')).join('');
    }
  } catch {
  }
  return text;
}

async function fetchWithTimeout(url, token) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: token ? { 'Circle-Token': token } : {},
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`CircleCI API returned HTTP ${response.status}.`);
    return response;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url, token) {
  const response = await fetchWithTimeout(url, token);
  return response.json();
}

export async function fetchText(url, token) {
  const response = await fetchWithTimeout(url, token);
  return response.text();
}

export async function fetchDatabaseReceipt(url, token) {
  const artifact = new URL(url);
  if (artifact.protocol !== 'https:' || artifact.username || artifact.password || artifact.port ||
      !/^(?:[a-z0-9-]+\.)?circle-artifacts\.com$/.test(artifact.hostname)) {
    throw new Error('Database verdict artifact has an untrusted URL.');
  }
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response = await fetch(artifact, { headers: { 'Circle-Token': token }, redirect: 'manual', signal });
  if ([302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location');
    const download = location ? new URL(location) : null;
    if (!download || download.protocol !== 'https:' || download.username || download.password || download.port ||
        !/^circleci-tasks-prod\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(download.hostname)) {
      throw new Error('Database verdict download has an untrusted URL.');
    }
    response = await fetch(download, { redirect: 'error', signal });
  }
  if (!response.ok) throw new Error(`Database verdict download returned HTTP ${response.status}.`);
  return response.text();
}

export async function fetchAllWorkflowJobs(workflowId, token) {
  const jobs = [];
  let pageToken = null;
  do {
    const query = pageToken ? `?page-token=${encodeURIComponent(pageToken)}` : '';
    const page = await fetchJson(`${CIRCLE_API_V2}workflow/${encodeURIComponent(workflowId)}/job${query}`, token);
    if (Array.isArray(page?.items)) jobs.push(...page.items);
    pageToken = page?.next_page_token || null;
  } while (pageToken);
  return jobs;
}

export async function fetchProjectPipelines(projectSlug, token, options = {}) {
  const slugPath = encodeProjectSlugPath(projectSlug);
  const limit = Number.isFinite(options?.limit) ? options.limit : 60;
  const branch = options?.branch;
  const pipelines = [];
  let pageToken = options?.pageToken || null;
  let pages = 0;
  do {
    const params = new URLSearchParams();
    if (branch) params.set('branch', branch);
    if (pageToken) params.set('page-token', pageToken);
    const query = params.toString() ? `?${params.toString()}` : '';
    const page = await fetchJson(`${CIRCLE_API_V2}project/${slugPath}/pipeline${query}`, token);
    if (Array.isArray(page?.items)) pipelines.push(...page.items);
    pageToken = page?.next_page_token || null;
    pages += 1;
    if (pages > 1000) throw new Error('CircleCI pipeline pagination exceeded the safety limit.');
  } while (pageToken && pipelines.length < limit);
  return pipelines.slice(0, limit);
}

export async function fetchWorkflowsForPipeline(pipelineId, token) {
  const workflows = [];
  let pageToken = null;
  let pages = 0;
  do {
    const query = pageToken ? `?page-token=${encodeURIComponent(pageToken)}` : '';
    const page = await fetchJson(`${CIRCLE_API_V2}pipeline/${encodeURIComponent(pipelineId)}/workflow${query}`, token);
    if (Array.isArray(page?.items)) workflows.push(...page.items);
    pageToken = page?.next_page_token || null;
    pages += 1;
    if (pages > 1000) throw new Error('CircleCI workflow pagination exceeded the safety limit.');
  } while (pageToken);
  return workflows;
}

export function assertFeatureDatabaseReceipt({ receipt, sha, ran, expectedSkip }) {
  const [verdict, head, base, reason, extra] = receipt.trim().split(' ');
  if (head !== sha || !/^(?:[0-9a-f]{40}|-)$/.test(base ?? '') || extra !== undefined) {
    throw new Error('Missing or stale database receipt for the candidate SHA.');
  }
  if (verdict === 'ran' && ran && [
    'untrusted-origin', 'unverifiable-base', 'unreadable-diff', 'empty-diff',
    'ineligible-diff', 'classifier-unavailable',
  ].includes(reason)) return 'ran';
  if (verdict === 'skipped' && !ran && expectedSkip === receipt.trim() &&
      /^[a-f0-9]{40}$/.test(base) && reason === 'eligible-diff') return 'skipped — eligible diff';
  throw new Error('Database receipt disagrees with the acceptance log or trusted diff verdict.');
}

async function verifyFeatureDatabaseEvidence({ pipeline, jobs, sha, cwd, token, source }) {
  const job = jobs.find(item => item.name === 'database-validation');
  const slug = encodeProjectSlugPath(pipeline.project_slug);
  const url = `${CIRCLE_API_V2}project/${slug}/${job.job_number}/artifacts`;
  const artifacts = await fetchJson(url, token);
  if (!Array.isArray(artifacts.items) || artifacts.next_page_token) {
    throw new Error('Database artifact inventory is incomplete.');
  }
  const logs = artifacts.items.filter(item => item.path === 'database-validation');
  const receipts = artifacts.items.filter(item =>
    ['database-skip-receipt', 'database-run-receipt'].includes(item.path));
  if (!source.includes('database-skip-receipt') && logs.length === 1 && receipts.length === 0) {
    return 'ran (legacy acceptance log)';
  }
  if (receipts.length !== 1 || logs.length > 1) {
    throw new Error('Missing or ambiguous database verdict artifact.');
  }
  const receipt = await fetchDatabaseReceipt(receipts[0].url, token);
  const ran = receipts[0].path === 'database-run-receipt' && logs.length === 1;
  let expectedSkip;
  if (receipts[0].path === 'database-skip-receipt' && logs.length === 0) {
    const classifier = fileURLToPath(new URL('./database-validation-diff.sh', import.meta.url));
    const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/usr/bin/bash';
    const env = { ...process.env, PATH: trustedPath };
    for (const key of Object.keys(env)) {
      if (/^(path|bash_env|env)$/i.test(key) && key !== 'PATH') delete env[key];
    }
    expectedSkip = execFileSync(bash, [classifier, verifiedCommitSha(cwd, sha)], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const [, , verdictBase] = expectedSkip.split(' ');
    const base = requireCommitSha(verdictBase);
    const trustedConfig = git(cwd, ['show', `${base}:.circleci/config.yml`]);
    const trustedClassifier = git(cwd, ['show', `${base}:scripts/ci/database-validation-diff.sh`]);
    const verifierClassifier = readFileSync(new URL('./database-validation-diff.sh', import.meta.url), 'utf8');
    if (source.trim() !== trustedConfig || verifierClassifier.trim() !== trustedClassifier) {
      throw new Error('Database skip did not execute the policy and config approved on develop.');
    }
  }
  if (!ran && (receipts[0].path !== 'database-skip-receipt' || logs.length !== 0)) {
    throw new Error('Database receipt and log inventory disagree.');
  }
  return assertFeatureDatabaseReceipt({ receipt, sha, ran, expectedSkip });
}

export async function fetchJobDetail(projectSlug, jobNumber, token) {
  const slugPath = encodeProjectSlugPath(projectSlug);
  const numericJobNumber = Number(jobNumber);
  if (!Number.isInteger(numericJobNumber) || numericJobNumber <= 0) {
    throw new Error(`Invalid CircleCI job number: ${jobNumber}`);
  }
  return fetchJson(`${CIRCLE_API_V1}project/${slugPath}/${numericJobNumber}`, token);
}

function parseGitRemote(remote) {
  const separator = remote.indexOf(':');
  if (separator < 1) return null;
  if (remote.startsWith('://', separator)) {
    const url = new URL(remote);
    if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) return null;
    return { hostname: url.hostname.toLowerCase(), path: url.pathname };
  }
  const authority = remote.slice(0, separator);
  if (/[\s/\\]/.test(authority)) return null;
  return {
    hostname: authority.slice(authority.lastIndexOf('@') + 1).toLowerCase(),
    path: remote.slice(separator + 1),
  };
}

function projectSlugFromGit(cwd) {
  try {
    const remote = git(cwd, ['config', '--get', 'remote.origin.url']);
    const parsed = parseGitRemote(remote);
    if (!parsed) return null;
    const { hostname, path } = parsed;
    const provider = hostname === 'github.com' ? 'gh' : hostname === 'bitbucket.org' ? 'bb' : null;
    if (!provider) return null;
    const repoStart = path.lastIndexOf('/');
    if (repoStart <= 0 || repoStart === path.length - 1) return null;
    const ownerStart = path.lastIndexOf('/', repoStart - 1);
    if (ownerStart >= repoStart - 1) return null;
    const owner = path.slice(ownerStart + 1, repoStart);
    const repo = path.slice(repoStart + 1);
    const name = repo.length > 4 && repo.endsWith('.git') ? repo.slice(0, -4) : repo;
    return `${provider}/${owner}/${name}`;
  } catch {
  }
  return null;
}

export async function resolvePipelineAndWorkflow(options, token, cwd, configuredSlug) {
  if (options.pipeline) {
    const pipeline = await fetchJson(`${CIRCLE_API_V2}pipeline/${encodeURIComponent(options.pipeline)}`, token);
    let workflow = null;
    if (options.workflow) {
      workflow = await fetchJson(`${CIRCLE_API_V2}workflow/${encodeURIComponent(options.workflow)}`, token);
    } else {
      const workflows = await fetchJson(`${CIRCLE_API_V2}pipeline/${encodeURIComponent(pipeline.id)}/workflow`, token);
      workflow = Array.isArray(workflows?.items) ? workflows.items[0] : null;
    }
    if (!workflow) throw new Error('No workflow found for the selected pipeline.');
    if (workflow.pipeline_id !== pipeline.id) {
      throw new Error('CircleCI workflow does not belong to the supplied pipeline.');
    }
    return { pipeline, workflow, sha: pipelineSha(pipeline) };
  }
  if (options.workflow) {
    const workflow = await fetchJson(`${CIRCLE_API_V2}workflow/${encodeURIComponent(options.workflow)}`, token);
    const pipeline = await fetchJson(`${CIRCLE_API_V2}pipeline/${encodeURIComponent(workflow.pipeline_id)}`, token);
    if (workflow.pipeline_id !== pipeline.id) {
      throw new Error('CircleCI workflow does not belong to the supplied pipeline.');
    }
    return { pipeline, workflow, sha: pipelineSha(pipeline) };
  }
  const slug = configuredSlug || projectSlugFromGit(cwd);
  if (!slug) {
    throw new Error(
      'Set CIRCLE_PROJECT_SLUG (or pass --project-slug, --pipeline, or --workflow) to query CircleCI for this repository.',
    );
  }
  const sha = options.sha || git(cwd, ['rev-parse', 'HEAD']);
  const slugPath = encodeProjectSlugPath(slug);
  const query = options.branch ? `?branch=${encodeURIComponent(options.branch)}` : '';
  const list = await fetchJson(`${CIRCLE_API_V2}project/${slugPath}/pipeline${query}`, token);
  const items = Array.isArray(list?.items) ? list.items : [];
  const matching = items.filter((pipeline) => shaMatchesPipeline(pipeline, sha));
  if (matching.length === 0) throw new Error(`No CircleCI pipeline matches SHA ${sha}.`);
  const pipeline = matching.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  const workflows = await fetchJson(`${CIRCLE_API_V2}pipeline/${encodeURIComponent(pipeline.id)}/workflow`, token);
  const workflow = Array.isArray(workflows?.items) ? workflows.items[0] : null;
  if (!workflow) throw new Error('No workflow found for the selected pipeline.');
  if (workflow.pipeline_id !== pipeline.id) {
    throw new Error('CircleCI workflow does not belong to the supplied pipeline.');
  }
  return { pipeline, workflow, sha };
}

function formatJobTable(jobs) {
  return jobs.map((job) => `${job.name}\t${job.status}\t${job.job_number ?? ''}`).join('\n');
}

export function formatEvidenceMarkdown(input = {}) {
  const lines = [];
  const sha = input.sha ?? input.finalSha ?? input.sourceSha ?? '';
  const pipelineNumber = input.pipelineNumber ?? input.pipeline?.number ?? '';
  const configMatch = input.configMatchStatus ?? input.configMatch ?? 'unknown';
  const workflowUrl = input.workflowUrl ?? '';
  lines.push(`- Final source SHA: \`${sha}\``);
  lines.push(
    `- CircleCI workflow/config revision and application/database job links: pipeline \`${pipelineNumber}\` (config: ${configMatch}), [workflow](${workflowUrl})`,
  );
  const jobs = Array.isArray(input.jobs) ? input.jobs : [];
  for (const job of jobs) {
    if (typeof job === 'string') {
      lines.push(`  - ${job}`);
    } else {
      const name = job?.name ?? '';
      const url = job?.url ?? '';
      const jobNumber = job?.jobNumber ? ` (#${job.jobNumber})` : '';
      lines.push(url ? `  - [\`${name}\`${jobNumber}](${url})` : `  - \`${name}\`${jobNumber}`);
    }
  }
  if (input.gitlabPipelineId) {
    lines.push(`- GitLab pipeline \`${input.gitlabPipelineId}\` (caller-supplied, unverified SHA/ref association)`);
  }
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      sha: { type: 'string' },
      branch: { type: 'string' },
      pipeline: { type: 'string' },
      workflow: { type: 'string' },
      'project-slug': { type: 'string' },
      job: { type: 'string' },
      tail: { type: 'string', default: '120' },
      'all-steps': { type: 'boolean', default: false },
      'env-file': { type: 'string' },
      'gitlab-pipeline': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  const command = positionals[0] || 'status';
  if (positionals.length > 1 || !['status', 'logs', 'evidence'].includes(command)) {
    throw new Error('Expected one of status, logs, or evidence.');
  }
  if (values.sha !== undefined) requireCommitSha(values.sha);
  if (!/^\d+$/.test(values.tail) || !Number.isSafeInteger(Number(values.tail))) {
    throw new Error('Expected --tail to be a non-negative integer.');
  }
  return { values, command };
}

export async function main(argv = process.argv.slice(2), overrides = {}) {
  const { values, command } = parseCliArgs(Array.isArray(argv) ? argv : process.argv.slice(2));
  if (overrides.fetchImpl) globalThis.fetch = overrides.fetchImpl;
  if (values.help) {
    console.log(
      'node scripts/ci/circleci-inspect.mjs <status|logs|evidence> [--sha <sha>] [--branch <name>] [--pipeline <uuid>] [--workflow <uuid>] [--project-slug <vcs/org/repo>] [--job <name>] [--tail 120] [--env-file <path>] [--gitlab-pipeline <id>]',
    );
    return 0;
  }
  const cwd = (overrides && overrides.cwd) ? overrides.cwd : process.cwd();
  const env = (overrides && overrides.env) ? overrides.env : process.env;
  const config = discoverCircleConfig(env, {
    cwd,
    envFile: values['env-file'],
    projectSlug: values['project-slug'],
  });
  if (!config.token) throw new Error('CIRCLE_TOKEN is missing from process environment and .env.dev.');
  const { pipeline, workflow, sha } = await resolvePipelineAndWorkflow(
    {
      sha: values.sha,
      branch: values.branch,
      pipeline: values.pipeline,
      workflow: values.workflow,
    },
    config.token,
    cwd,
    config.projectSlug,
  );
  const resolvedSha = sha || values.sha || pipelineSha(pipeline);
  if (values.sha && !shaMatchesPipeline(pipeline, values.sha)) {
    throw new Error('Pipeline SHA does not match requested SHA.');
  }

  const jobs = await fetchAllWorkflowJobs(workflow.id, config.token);

  if (command === 'status') {
    console.log(`Pipeline: ${pipeline.number}`);
    console.log(`Workflow: ${workflow.name} (${workflow.status})`);
    console.log(`SHA: ${pipelineSha(pipeline)}`);
    console.log(`Ref: ${pipelineRef(pipeline)}`);
    console.log('Jobs:');
    console.log(formatJobTable(jobs));
    const expectedWorkflow = workflow.name;
    const expectedRef = values.branch
      ? values.branch.startsWith('refs/')
        ? values.branch
        : `refs/heads/${values.branch}`
      : pipelineRef(pipeline);
    const evidence = {
      sha: pipelineSha(pipeline),
      ref: pipelineRef(pipeline),
      pipelineId: pipeline.id,
      projectId: pipeline.project_slug,
      workflow: workflow.name,
      jobs: jobs.map((job) => ({
        name: job.name,
        status: job.status,
        pipelineId: pipeline.id,
        projectId: job.project_slug || pipeline.project_slug,
      })),
    };
    try {
      if (Object.hasOwn(requiredJobsByWorkflow, expectedWorkflow)) {
        if (workflow.status !== 'success') {
          throw new Error(`CircleCI workflow status is ${workflow.status}, not success.`);
        }
        assertCircleCiEvidence({
          expectedSha: resolvedSha,
          expectedRef,
          expectedPipelineId: pipeline.id,
          expectedProjectId: pipeline.project_slug,
          expectedWorkflow,
          evidence,
        });
        console.log('CircleCI evidence: PASS');
      } else {
        console.log('CircleCI evidence: workflow has no canonical job set');
      }
    } catch (error) {
      console.log(`CircleCI evidence: FAIL - ${error.message}`);
      const required = Object.hasOwn(requiredJobsByWorkflow, expectedWorkflow)
        ? requiredJobsForWorkflow(expectedWorkflow)
        : [];
      const present = new Set(jobs.map((job) => job.name));
      const missing = required.filter((name) => !present.has(name));
      const failed = jobs
        .filter((job) => required.includes(job.name) && job.status !== 'success')
        .map((job) => job.name);
      if (missing.length) console.log(`Missing canonical jobs: ${missing.join(', ')}`);
      if (failed.length) console.log(`Failed canonical jobs: ${failed.join(', ')}`);
      return 1;
    }
    return 0;
  }

  if (command === 'logs') {
    const tailCount = Number(values.tail) || 120;
    const targetJobs = values.job
      ? jobs.filter((job) => job.name === values.job)
      : jobs.filter((job) => job.status && job.status !== 'success');
    for (const job of targetJobs) {
      let output = '';
      const slugPath = encodeProjectSlugPath(job.project_slug || pipeline.project_slug);
      const detail = await fetchJson(`${CIRCLE_API_V1}project/${slugPath}/${job.job_number}`, config.token);
      const actions = (detail?.steps || []).flatMap((step) => step?.actions || []);
      const selectedActions = values['all-steps']
        ? actions
        : actions.filter((action) => action?.failed);
      const chosen = selectedActions.length > 0 ? selectedActions : actions.slice(-1);
      for (const action of chosen) {
        if (!action?.output_url || !action.output_url.startsWith('https://')) continue;
        output += parseActionOutput(await fetchText(action.output_url, null));
      }
      const lines = redactToken(output, config.token).split(/\r?\n/);
      console.log(`===== ${job.name} (#${job.job_number}) =====`);
      console.log(lines.slice(-tailCount).join('\n'));
    }
    return 0;
  }

  if (command === 'evidence') {
    const configResponse = await fetchJson(
      `${CIRCLE_API_V2}pipeline/${encodeURIComponent(pipeline.id)}/config`,
      config.token,
    ).catch(() => null);
    let configMatch = 'unknown';
    if (configResponse?.source) {
      try {
        const committedConfig = git(cwd, ['show', `${requireCommitSha(resolvedSha)}:.circleci/config.yml`]);
        configMatch =
          configResponse.source.replace(/\r\n/g, '\n').trim() ===
          committedConfig.replace(/\r\n/g, '\n').trim()
            ? 'match'
            : 'mismatch';
      } catch {
        configMatch = 'unknown';
      }
    }
    const expectedWorkflow = workflow.name;
    const expectedRef = values.branch
      ? values.branch.startsWith('refs/')
        ? values.branch
        : `refs/heads/${values.branch}`
      : pipelineRef(pipeline);
    const evidenceJobs = jobs.map((job) => ({
      name: job.name,
      status: job.status,
      pipelineId: pipeline.id,
      projectId: job.project_slug || pipeline.project_slug,
    }));
    const evidence = {
      sha: pipelineSha(pipeline),
      ref: pipelineRef(pipeline),
      pipelineId: pipeline.id,
      projectId: pipeline.project_slug,
      workflow: workflow.name,
      jobs: evidenceJobs,
    };
    if (workflow.status !== 'success') {
      throw new Error(`CircleCI workflow status is ${workflow.status}, not success.`);
    }
    if (!Object.hasOwn(requiredJobsByWorkflow, expectedWorkflow)) {
      throw new Error(`Unknown CircleCI workflow "${expectedWorkflow}"; no required job set is defined.`);
    }
    assertCircleCiEvidence({
      expectedSha: resolvedSha,
      expectedRef,
      expectedPipelineId: pipeline.id,
      expectedProjectId: pipeline.project_slug,
      expectedWorkflow,
      evidence,
    });
    if (configMatch !== 'match') {
      throw new Error(`CircleCI config comparison is ${configMatch}, not match.`);
    }
    if (expectedWorkflow === 'pilot-validation') {
      if (pipeline.trigger_parameters?.gitlab?.checkout_sha !== resolvedSha) {
        throw new Error('Feature pipeline is missing the exact GitLab checkout SHA.');
      }
      const verdict = await verifyFeatureDatabaseEvidence({
        pipeline, jobs, sha: resolvedSha, cwd, token: config.token, source: configResponse.source,
      });
      console.log(`Database validation: ${verdict}`);
    }
    const workflowUrl = `https://app.circleci.com/pipelines/${pipeline.project_slug}/${pipeline.number}/workflows/${workflow.id}`;
    const required = requiredJobsForWorkflow(workflow.name);
    const jobLinks = required.map((name) => {
      const job = jobs.find((item) => item.name === name);
      const url = job
        ? `https://app.circleci.com/pipelines/${pipeline.project_slug}/${pipeline.number}/workflows/${workflow.id}/jobs/${job.job_number}`
        : '';
      return { name, jobNumber: job?.job_number, url };
    });
    console.log(
      formatEvidenceMarkdown({
        sha: pipelineSha(pipeline),
        pipelineNumber: pipeline.number,
        configMatchStatus: configMatch,
        workflowUrl,
        jobs: jobLinks,
        gitlabPipelineId: values['gitlab-pipeline'],
      }),
    );
    return 0;
  }

  throw new Error(`Unknown command: ${command}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .then((code) => {
      process.exitCode = code ?? 0;
    })
    .catch((error) => {
      let token;
      try {
        const { values } = parseCliArgs(process.argv.slice(2));
        ({ token } = discoverCircleToken(process.env, { envFile: values['env-file'] }));
      } catch {
        token = process.env.CIRCLE_TOKEN;
      }
      console.error(redactToken(error.message, token));
      process.exitCode = 1;
    });
}
