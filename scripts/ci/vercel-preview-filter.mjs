import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

export function normalizeProject(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'web' || normalized === 'gymsas-web' || normalized === 'frontend') return 'web';
  if (normalized === 'api' || normalized === 'gymsas-api' || normalized === 'backend') return 'api';
  return normalized || undefined;
}

export function isDevelopRef(ref) {
  const value = String(ref ?? '').trim().toLowerCase();
  return value === 'develop' || value === 'refs/heads/develop' || value === 'refs/remotes/origin/develop';
}

export function isMainRef(ref) {
  const value = String(ref ?? '').trim().toLowerCase();
  return value === 'main' || value === 'master' || value === 'refs/heads/main' || value === 'refs/heads/master' || value === 'origin/main' || value === 'origin/master' || value === 'refs/remotes/origin/main' || value === 'refs/remotes/origin/master';
}

export function classifyPath(filePath) {
  const raw = String(filePath ?? '');
  const candidate = raw.startsWith('./') ? raw.slice(2) : raw;
  if (!candidate) return 'unknown';
  if (candidate === 'apps/web' || candidate.startsWith('apps/web/')) return 'web';
  if (candidate === 'apps/api' || candidate.startsWith('apps/api/')) return 'api';
  if (candidate === 'package.json' || candidate === 'pnpm-lock.yaml' ||
      candidate === 'pnpm-workspace.yaml' || candidate === 'turbo.json' ||
      candidate === 'tsconfig.json' || candidate === 'tsconfig.base.json' ||
      candidate === '.gitlab-ci.yml' || candidate === '.circleci/config.yml' ||
      candidate === 'vercel.json') {
    return 'shared';
  }
  if (candidate.startsWith('packages/') || candidate.startsWith('supabase/') ||
      candidate.startsWith('scripts/') || candidate.startsWith('docs/')) {
    return 'shared';
  }
  if (!candidate.includes('/') && !candidate.includes('\\')) return 'shared';
  return 'unknown';
}

export function classifyPaths(filePaths) {
  const result = { web: [], api: [], shared: [], unknown: [] };
  for (const filePath of filePaths ?? []) {
    const category = classifyPath(filePath);
    result[category].push(String(filePath));
  }
  return result;
}

export function resolveRepoRoot(cwd = process.cwd()) {
  try {
    const root = git(cwd, ['rev-parse', '--show-toplevel']).trim();
    if (root) return root;
  } catch {
  }
  let dir = resolve(cwd);
  while (true) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml')) || existsSync(join(dir, 'pnpm-lock.yaml'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(cwd);
}

export function refExists(cwd, ref) {
  if (!ref) return false;
  try {
    git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

export function isShallowRepository(cwd) {
  try {
    return git(cwd, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
  } catch {
    return true;
  }
}

export function resolveMergeBaseSafe(cwd, baseRef) {
  if (!baseRef || !refExists(cwd, 'HEAD')) {
    return { ok: false, reason: 'missing-ref', mergeBase: null, count: 0 };
  }
  let output;
  try {
    output = git(cwd, ['merge-base', '--all', 'HEAD', baseRef]).trim();
  } catch {
    return { ok: false, reason: 'missing-merge-base', mergeBase: null, count: 0 };
  }
  const bases = output.split(/\s+/).filter(Boolean);
  if (bases.length === 0) {
    return { ok: false, reason: 'missing-merge-base', mergeBase: null, count: 0 };
  }
  if (bases.length !== 1) {
    return { ok: false, reason: 'ambiguous-merge-base', mergeBase: null, count: bases.length };
  }
  const mergeBase = bases[0];
  try {
    git(cwd, ['merge-base', '--is-ancestor', mergeBase, 'HEAD']);
    git(cwd, ['merge-base', '--is-ancestor', mergeBase, baseRef]);
  } catch {
    return { ok: false, reason: 'invalid-merge-base', mergeBase: null, count: 1 };
  }
  return { ok: true, reason: 'ok', mergeBase, count: 1 };
}

export function getChangedFiles(cwd, mergeBase) {
  if (!mergeBase) throw new Error('Missing merge base.');
  const output = git(cwd, ['diff', '--name-only', '--no-renames', '-z', mergeBase, 'HEAD']);
  return output.split('\0').filter(Boolean);
}

const BINDING_ENV_NAMES = [
  'VERCEL_GITLAB_PREVIEW_BINDING',
  'VERCEL_PREVIEW_BINDING',
  'VERCEL_GITLAB_TARGET_BINDING',
  'VERCEL_PREVIEW_TARGET_BINDING',
  'VERCEL_MR_BINDING',
  'VERCEL_PREVIEW_BINDING_JSON',
  'PREVIEW_BINDING',
];

function normalizeKey(key) {
  return String(key ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function asObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
    }
  }
  return null;
}

function container(obj, names) {
  if (!obj || typeof obj !== 'object') return null;
  const normalizedNames = names.map(normalizeKey);
  for (const [key, value] of Object.entries(obj)) {
    if (normalizedNames.includes(normalizeKey(key)) && value && typeof value === 'object' && !Array.isArray(value)) {
      return value;
    }
  }
  return null;
}

function field(obj, candidates) {
  if (!obj || typeof obj !== 'object') return undefined;
  const normalizedCandidates = candidates.map(normalizeKey);
  for (const [key, value] of Object.entries(obj)) {
    if (normalizedCandidates.includes(normalizeKey(key))) return value;
  }
  return undefined;
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return undefined;
}

function readBindingInput(opts, env) {
  if (opts && opts.binding !== undefined) {
    const obj = asObject(opts.binding);
    if (obj) return obj;
  }
  for (const name of BINDING_ENV_NAMES) {
    const raw = env[name];
    if (raw && String(raw).trim()) {
      const obj = asObject(raw);
      if (obj) return obj;
    }
  }
  return null;
}

function isPreviewTrigger(value) {
  if (value === true) return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'preview' || normalized === 'true' || normalized === '1';
  }
  if (value && typeof value === 'object') {
    return isPreviewTrigger(
      value.preview ?? value.isPreview ?? value.trigger ?? value.environment ??
      value.deployment ?? value.type ?? value.VERCEL_ENV
    );
  }
  return false;
}

function fullSha(value) {
  return /^[0-9a-f]{40}$/i.test(String(value ?? '').trim());
}

function buildResult(reason, details = {}) {
  return {
    build: true,
    shouldBuild: true,
    skip: false,
    decision: 'build',
    exitCode: 1,
    reason,
    failOpen: details.failOpen !== false,
    project: details.project,
    ref: details.ref,
    base: details.base,
    mergeBase: details.mergeBase ?? null,
    changedFiles: details.changedFiles ?? [],
    classification: details.classification ?? { web: [], api: [], shared: [], unknown: [] },
    buildCpuAvoided: false,
    deploymentSlotAvoided: false,
  };
}

function skipResult(reason, details = {}) {
  return {
    build: false,
    shouldBuild: false,
    skip: true,
    decision: 'skip',
    exitCode: 0,
    reason,
    failOpen: false,
    project: details.project,
    ref: details.ref,
    base: details.base,
    mergeBase: details.mergeBase ?? null,
    changedFiles: details.changedFiles ?? [],
    classification: details.classification ?? { web: [], api: [], shared: [], unknown: [] },
    buildCpuAvoided: true,
    deploymentSlotAvoided: false,
  };
}

export function decidePreviewBuild(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const cwdInput = opts.cwd ?? process.cwd();
  const repoRoot = resolveRepoRoot(cwdInput);
  const project = normalizeProject(opts.project ?? env.VERCEL_PROJECT_NAME ?? env.PROJECT);

  const binding = readBindingInput(opts, env);
  if (!binding) {
    return buildResult('missing trusted preview binding; fail open', {
      failOpen: true,
      project,
    });
  }

  const srcContainer = container(binding, ['source', 'head', 'from', 'sourceCommit']);
  const tgtContainer = container(binding, ['target', 'base', 'to', 'targetCommit']);
  const mrContainer = container(binding, ['mergeRequest', 'merge_request', 'pullRequest', 'pull_request', 'mr', 'request']);
  const triggerContainer = container(binding, ['trigger', 'preview', 'environment', 'deployment', 'vercel']);

  const bindingProvider = firstDefined(
    field(binding, ['provider', 'gitProvider', 'vercelProvider']),
    field(triggerContainer, ['provider', 'gitProvider'])
  );
  const bindingProject = firstDefined(
    field(binding, ['project', 'projectIdentity', 'projectName', 'vercelProject']),
    field(triggerContainer, ['project', 'projectName'])
  );
  const bindingMrId = firstDefined(
    field(mrContainer, ['id', 'iid', 'mergeRequestId', 'merge_request_id', 'pullRequestId', 'pull_request_id', 'mrId', 'mr_id']),
    field(binding, ['pullRequestId', 'pull_request_id', 'mergeRequestId', 'merge_request_id', 'mrId', 'mr_id', 'mergeRequest', 'pullRequest'])
  );
  const bindingSourceRef = firstDefined(
    field(srcContainer, ['ref', 'branch', 'name', 'sourceRef', 'source_ref', 'commitRef', 'headRef']),
    field(binding, ['sourceRef', 'source_ref', 'sourceBranch', 'source_branch', 'headRef', 'head_ref', 'source', 'ref', 'branch'])
  );
  const bindingSourceSha = firstDefined(
    field(srcContainer, ['sha', 'commitSha', 'commit', 'sourceSha', 'source_sha', 'headSha', 'head_sha']),
    field(binding, ['sourceSha', 'source_sha', 'sourceCommitSha', 'source_commit_sha', 'sourceCommit', 'headSha', 'head_sha', 'commitSha', 'commit_sha'])
  );
  const bindingTargetRef = firstDefined(
    field(tgtContainer, ['ref', 'branch', 'name', 'targetRef', 'target_ref', 'baseRef', 'base_ref']),
    field(binding, ['targetRef', 'target_ref', 'targetBranch', 'target_branch', 'baseRef', 'base_ref', 'baseBranch', 'base_branch', 'target', 'base'])
  );
  const bindingTargetSha = firstDefined(
    field(tgtContainer, ['sha', 'commitSha', 'commit', 'targetSha', 'target_sha', 'baseSha', 'base_sha']),
    field(binding, ['targetSha', 'target_sha', 'targetCommitSha', 'target_commit_sha', 'targetCommit', 'baseSha', 'base_sha', 'baseCommit', 'base_commit'])
  );
  const bindingTrigger = firstDefined(
    field(triggerContainer, ['preview', 'isPreview', 'trigger', 'environment', 'deployment', 'type', 'VERCEL_ENV']),
    field(binding, ['preview', 'isPreview', 'trigger', 'environment', 'deployment', 'type'])
  );

  const nativeProvider = String(env.VERCEL_GIT_PROVIDER ?? '').trim();
  const nativeRef = String(env.VERCEL_GIT_COMMIT_REF ?? '').trim();
  const nativeSha = String(env.VERCEL_GIT_COMMIT_SHA ?? '').trim();
  const nativeMrId = String(env.VERCEL_GIT_PULL_REQUEST_ID ?? '').trim();
  const nativeEnv = String(env.VERCEL_ENV ?? '').trim();

  if (String(bindingProvider ?? '').trim().toLowerCase() !== 'gitlab' ||
      nativeProvider.toLowerCase() !== 'gitlab' ||
      String(bindingProvider).trim().toLowerCase() !== nativeProvider.toLowerCase()) {
    return buildResult('provider mismatch or non-GitLab context; fail open', {
      failOpen: true,
      project,
    });
  }

  if (bindingProject !== undefined && normalizeProject(bindingProject) !== project) {
    return buildResult('project identity mismatch; fail open', {
      failOpen: true,
      project,
    });
  }

  if (!bindingMrId || String(bindingMrId).trim() !== nativeMrId || !nativeMrId) {
    return buildResult('merge request identity mismatch; fail open', {
      failOpen: true,
      project,
    });
  }

  if (!bindingSourceRef || String(bindingSourceRef).trim() !== nativeRef || !nativeRef) {
    return buildResult('source ref mismatch; fail open', {
      failOpen: true,
      project,
    });
  }

  if (!fullSha(bindingSourceSha) || !fullSha(nativeSha) ||
      String(bindingSourceSha).trim().toLowerCase() !== nativeSha.toLowerCase()) {
    return buildResult('source SHA mismatch; fail open', {
      failOpen: true,
      project,
    });
  }

  if (!bindingTargetRef || !String(bindingTargetRef).trim()) {
    return buildResult('missing trusted target ref; fail open', {
      failOpen: true,
      project,
    });
  }

  if (!fullSha(bindingTargetSha)) {
    return buildResult('missing trusted target SHA; fail open', {
      failOpen: true,
      project,
    });
  }

  if (nativeEnv.toLowerCase() !== 'preview' || !isPreviewTrigger(bindingTrigger)) {
    return buildResult('not a verified preview trigger; fail open', {
      failOpen: true,
      project,
    });
  }

  const ref = String(bindingSourceRef).trim();
  const targetRef = String(bindingTargetRef).trim();
  const targetSha = String(bindingTargetSha).trim();
  const sourceSha = String(bindingSourceSha).trim();

  if (isDevelopRef(ref)) {
    return buildResult('develop always builds previews', {
      failOpen: false,
      project,
      ref,
      base: targetRef,
    });
  }

  if (isMainRef(ref)) {
    return buildResult('main suppression is owned by Vercel Git settings; preview filter does not cancel', {
      failOpen: false,
      project,
      ref,
      base: targetRef,
    });
  }

  let headSha = '';
  try {
    headSha = git(repoRoot, ['rev-parse', 'HEAD']).trim();
  } catch {
    return buildResult('cannot resolve HEAD; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef,
    });
  }
  if (!fullSha(sourceSha) || sourceSha.toLowerCase() !== headSha.toLowerCase()) {
    return buildResult('source SHA does not match HEAD; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef,
    });
  }

  if (isShallowRepository(repoRoot)) {
    return buildResult('shallow repository; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef,
    });
  }

  const resolvedTarget = refExists(repoRoot, targetRef) ? targetRef : null;
  if (!resolvedTarget) {
    return buildResult('unresolved target ref; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef,
    });
  }

  let targetCommit = '';
  try {
    targetCommit = git(repoRoot, ['rev-parse', `${resolvedTarget}^{commit}`]).trim();
  } catch {
    targetCommit = '';
  }
  if (!targetCommit || targetCommit.toLowerCase() !== targetSha.toLowerCase()) {
    return buildResult('target SHA mismatch; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef,
    });
  }

  const mergeBaseResult = resolveMergeBaseSafe(repoRoot, resolvedTarget);
  if (!mergeBaseResult.ok) {
    return buildResult(`${mergeBaseResult.reason.replace(/-/g, ' ')}; fail open`, {
      failOpen: true,
      project,
      ref,
      base: targetRef,
      mergeBase: mergeBaseResult.mergeBase,
    });
  }
  const mergeBase = mergeBaseResult.mergeBase;

  let changedFiles;
  if (Array.isArray(opts.changedFiles)) {
    changedFiles = [...opts.changedFiles];
  } else {
    try {
      changedFiles = getChangedFiles(repoRoot, mergeBase);
    } catch {
      return buildResult('cannot read changed files; fail open', {
        failOpen: true,
        project,
        ref,
        base: targetRef,
        mergeBase,
      });
    }
  }

  const classification = classifyPaths(changedFiles);

  if (classification.unknown.length > 0) {
    return buildResult('unclassified changed path; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef,
      mergeBase,
      changedFiles,
      classification,
    });
  }

  if (changedFiles.length === 0) {
    return buildResult('no changed paths; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef,
      mergeBase,
      changedFiles,
      classification,
    });
  }

  if (classification.shared.length > 0) {
    return buildResult('shared or transitive input changed', {
      failOpen: false,
      project,
      ref,
      base: targetRef,
      mergeBase,
      changedFiles,
      classification,
    });
  }

  if (project === 'web') {
    if (classification.web.length > 0) {
      return buildResult('web paths changed', {
        failOpen: false,
        project,
        ref,
        base: targetRef,
        mergeBase,
        changedFiles,
        classification,
      });
    }
    if (classification.api.length === changedFiles.length) {
      return skipResult('API-only changes do not affect the web preview', {
        project,
        ref,
        base: targetRef,
        mergeBase,
        changedFiles,
        classification,
      });
    }
    return buildResult('mixed changed paths; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef,
      mergeBase,
      changedFiles,
      classification,
    });
  }

  if (project === 'api') {
    if (classification.api.length > 0) {
      return buildResult('API paths changed', {
        failOpen: false,
        project,
        ref,
        base: targetRef,
        mergeBase,
        changedFiles,
        classification,
      });
    }
    if (classification.web.length === changedFiles.length) {
      return skipResult('web-only changes do not affect the API preview', {
        project,
        ref,
        base: targetRef,
        mergeBase,
        changedFiles,
        classification,
      });
    }
    return buildResult('mixed changed paths; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef,
      mergeBase,
      changedFiles,
      classification,
    });
  }

  return buildResult('unknown project; fail open', {
    failOpen: true,
    project,
    ref,
    base: targetRef,
    mergeBase,
    changedFiles,
    classification,
  });
}

export default decidePreviewBuild;

async function main() {
  try {
    const { values } = parseArgs({
      options: {
        project: { type: 'string' },
        json: { type: 'boolean' },
      },
      allowPositionals: true,
    });

    const project = values.project || (values.positionals && values.positionals[0]);
    if (!project) {
      throw new Error('Missing --project web|api');
    }

    const result = decidePreviewBuild({ project });

    if (values.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Vercel preview filter: ${result.build ? 'BUILD' : 'SKIP'} (${result.reason})`);
    }
    process.exitCode = result.exitCode;
  } catch (error) {
    console.error(`Vercel preview filter: BUILD (fail-open: ${error?.message || error})`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main();
}
