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

export function isGitLabProvider(provider) {
  return String(provider ?? '').trim().toLowerCase() === 'gitlab';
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
    try {
      return existsSync(join(cwd, '.git', 'shallow'));
    } catch {
      return false;
    }
  }
}

export function resolveBaseRef(cwd, preferred) {
  if (!preferred) return null;
  return refExists(cwd, preferred) ? preferred : null;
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
  const output = git(cwd, ['diff', '--name-status', '-z', mergeBase, 'HEAD']);
  const tokens = output.split('\0');
  const files = [];
  let i = 0;
  while (i < tokens.length) {
    const status = tokens[i++];
    if (status === undefined || status === '') continue;
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = tokens[i++];
      const newPath = tokens[i++];
      if (oldPath) files.push(oldPath);
      if (newPath && newPath !== oldPath) files.push(newPath);
    } else {
      const path = tokens[i++];
      if (path) files.push(path);
    }
  }
  const seen = new Set();
  const unique = [];
  for (const file of files) {
    if (seen.has(file)) continue;
    seen.add(file);
    unique.push(file);
  }
  return unique;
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
    potentialBuildCpuAvoided: false,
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
    potentialBuildCpuAvoided: true,
    deploymentSlotAvoided: false,
  };
}

function readTargetEnv(env) {
  return {
    ref:
      env.VERCEL_GIT_TARGET_REF ||
      env.PREVIEW_TARGET_REF ||
      env.TARGET_REF ||
      env.GITLAB_MERGE_REQUEST_TARGET_BRANCH ||
      env.MERGE_REQUEST_TARGET_BRANCH ||
      env.GITLAB_TARGET_BRANCH ||
      '',
    sha:
      env.VERCEL_GIT_TARGET_SHA ||
      env.PREVIEW_TARGET_SHA ||
      env.TARGET_SHA ||
      env.GITLAB_MERGE_REQUEST_TARGET_SHA ||
      env.MERGE_REQUEST_TARGET_SHA ||
      env.GITLAB_TARGET_SHA ||
      '',
  };
}

export function decidePreviewBuild(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const cwdInput = opts.cwd ?? process.cwd();
  const repoRoot = resolveRepoRoot(cwdInput);
  const project = normalizeProject(opts.project ?? env.VERCEL_PROJECT_NAME ?? env.PROJECT);
  const ref = String(opts.ref ?? opts.branch ?? env.VERCEL_GIT_COMMIT_REF ?? '').trim();
  const provider = String(opts.provider ?? env.VERCEL_GIT_PROVIDER ?? '').trim();
  const sourceSha = String(opts.sourceSha ?? opts.commitSha ?? env.VERCEL_GIT_COMMIT_SHA ?? '').trim();
  const mrId = String(opts.pullRequestId ?? opts.mergeRequestId ?? env.VERCEL_GIT_PULL_REQUEST_ID ?? '').trim();

  const envTarget = readTargetEnv(env);
  const targetRef = String(opts.targetRef ?? opts.target ?? opts.base ?? opts.baseRef ?? envTarget.ref ?? '').trim();
  const targetSha = String(opts.targetSha ?? opts.targetCommit ?? opts.baseSha ?? envTarget.sha ?? '').trim();

  const shallowOverride = opts.isShallow ?? opts.shallow;
  const changedFilesInput = opts.changedFiles ?? opts.files ?? opts.changedPaths ?? opts.paths;

  if (isDevelopRef(ref)) {
    return buildResult('develop always builds previews', {
      failOpen: false,
      project,
      ref,
      base: targetRef || undefined,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }

  if (isMainRef(ref)) {
    return buildResult('main suppression is owned by Vercel Git settings; preview filter does not cancel', {
      failOpen: false,
      project,
      ref,
      base: targetRef || undefined,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }

  let headSha = '';
  try {
    headSha = git(repoRoot, ['rev-parse', 'HEAD']).trim();
  } catch {
    headSha = '';
  }
  if (sourceSha && headSha && sourceSha !== headSha) {
    return buildResult('source SHA does not match HEAD; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef || undefined,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }

  if (!mrId) {
    return buildResult('ordinary push without merge request identity; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef || undefined,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }

  if (!isGitLabProvider(provider)) {
    return buildResult('indistinguishable or non-GitLab provider context; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef || undefined,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }

  const shallow = typeof shallowOverride === 'boolean'
    ? shallowOverride
    : isShallowRepository(repoRoot);
  if (shallow) {
    return buildResult('shallow repository; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef || undefined,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }

  if (!targetRef) {
    return buildResult('missing trusted target ref; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef || undefined,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }
  const resolvedTarget = resolveBaseRef(repoRoot, targetRef);
  if (!resolvedTarget) {
    return buildResult('unresolved target ref; fail open', {
      failOpen: true,
      project,
      ref,
      base: targetRef,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }
  if (targetSha) {
    let targetCommit = '';
    try {
      targetCommit = git(repoRoot, ['rev-parse', `${resolvedTarget}^{commit}`]).trim();
    } catch {
      targetCommit = '';
    }
    if (!targetCommit || targetCommit !== targetSha) {
      return buildResult('target SHA mismatch; fail open', {
        failOpen: true,
        project,
        ref,
        base: targetRef,
        changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
      });
    }
  }

  const mergeBaseResult = resolveMergeBaseSafe(repoRoot, resolvedTarget);
  if (!mergeBaseResult.ok) {
    return buildResult(`${mergeBaseResult.reason.replace(/-/g, ' ')}; fail open`, {
      failOpen: true,
      project,
      ref,
      base: targetRef,
      mergeBase: mergeBaseResult.mergeBase,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }
  const mergeBase = mergeBaseResult.mergeBase;

  let changedFiles;
  if (Array.isArray(changedFilesInput)) {
    changedFiles = [...changedFilesInput];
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
  const changedCount = changedFiles.length;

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

  if (changedCount === 0) {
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
    if (classification.api.length === changedCount) {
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
    if (classification.web.length === changedCount) {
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
        ref: { type: 'string' },
        provider: { type: 'string' },
        cwd: { type: 'string' },
        'target-ref': { type: 'string' },
        'target-sha': { type: 'string' },
        'source-sha': { type: 'string' },
        'pull-request-id': { type: 'string' },
        base: { type: 'string' },
        json: { type: 'boolean' },
      },
      allowPositionals: true,
    });

    const cwd = values.cwd || process.cwd();
    const project = values.project || (values.positionals && values.positionals[0]);
    const targetRef = values['target-ref'] || values.base;

    const result = decidePreviewBuild({
      project,
      ref: values.ref,
      provider: values.provider,
      cwd,
      targetRef,
      targetSha: values['target-sha'],
      sourceSha: values['source-sha'],
      pullRequestId: values['pull-request-id'],
    });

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
