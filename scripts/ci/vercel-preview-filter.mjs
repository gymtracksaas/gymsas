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
  return value === 'develop' || value === 'refs/heads/develop' || value === 'origin/develop' || value === 'refs/remotes/origin/develop';
}

export function isMainRef(ref) {
  const value = String(ref ?? '').trim().toLowerCase();
  return value === 'main' || value === 'master' || value === 'refs/heads/main' || value === 'refs/heads/master' || value === 'origin/main' || value === 'origin/master';
}

export function isGitLabProvider(provider) {
  return String(provider ?? '').trim().toLowerCase() === 'gitlab';
}

export function classifyPath(filePath) {
  const normalized = String(filePath ?? '').trim().replace(/\\/g, '/').replace(/^\.?\//, '');
  if (!normalized) return 'unknown';
  if (normalized === 'apps/web' || normalized.startsWith('apps/web/')) return 'web';
  if (normalized === 'apps/api' || normalized.startsWith('apps/api/')) return 'api';
  if (normalized === 'package.json' || normalized === 'pnpm-lock.yaml' ||
      normalized === 'pnpm-workspace.yaml' || normalized === 'turbo.json' ||
      normalized === 'tsconfig.json' || normalized === 'tsconfig.base.json' ||
      normalized === '.gitlab-ci.yml' || normalized === '.circleci/config.yml') {
    return 'shared';
  }
  if (normalized.startsWith('packages/') || normalized.startsWith('supabase/') ||
      normalized.startsWith('scripts/') || normalized.startsWith('docs/')) {
    return 'shared';
  }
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

export function resolveBaseRef(cwd, preferred = 'origin/develop') {
  const candidates = [
    preferred,
    'origin/develop',
    'develop',
    'refs/remotes/origin/develop',
    'refs/heads/develop',
  ];
  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (refExists(cwd, candidate)) return candidate;
  }
  return null;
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
  const output = git(cwd, ['diff', '--name-only', '-z', '--no-renames', mergeBase, 'HEAD']);
  return output.split('\0').map(value => value.trim()).filter(Boolean);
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

export function decidePreviewBuild(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const cwdInput = opts.cwd ?? opts.repoRoot ?? opts.root ?? process.cwd();
  const repoRoot = resolveRepoRoot(cwdInput);
  const project = normalizeProject(opts.project ?? opts.vercelProject ?? opts.name ?? env.VERCEL_PROJECT_NAME ?? env.PROJECT);
  const ref = String(opts.ref ?? opts.branch ?? env.VERCEL_GIT_COMMIT_REF ?? '').trim();
  const provider = String(opts.provider ?? env.VERCEL_GIT_PROVIDER ?? '').trim();
  const basePreferred = opts.base ?? opts.baseRef ?? opts.target ?? 'origin/develop';
  const baseForOutput = String(basePreferred);

  const shallowOverride = opts.isShallow ?? opts.shallow;
  const changedFilesInput = opts.changedFiles ?? opts.files ?? opts.changedPaths ?? opts.paths;

  if (isDevelopRef(ref)) {
    return buildResult('develop always builds previews', {
      failOpen: false,
      project,
      ref,
      base: baseForOutput,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }

  if (isMainRef(ref)) {
    return skipResult('main Git suppression is preserved', {
      project,
      ref,
      base: baseForOutput,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }

  if (!isGitLabProvider(provider)) {
    return buildResult('indistinguishable or non-GitLab provider context; fail open', {
      failOpen: true,
      project,
      ref,
      base: baseForOutput,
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
      base: baseForOutput,
      changedFiles: Array.isArray(changedFilesInput) ? [...changedFilesInput] : [],
    });
  }

  let mergeBase = opts.mergeBase ?? null;
  let changedFiles;
  let baseRef = null;

  if (Array.isArray(changedFilesInput)) {
    changedFiles = [...changedFilesInput];
    if (opts.mergeBaseCount != null && opts.mergeBaseCount !== 1) {
      return buildResult('ambiguous merge base; fail open', {
        failOpen: true, project, ref, base: baseForOutput,
        mergeBase, changedFiles, classification: classifyPaths(changedFiles),
      });
    }
    if (opts.ambiguous === true || opts.ambiguousMergeBase === true) {
      return buildResult('ambiguous merge base; fail open', {
        failOpen: true, project, ref, base: baseForOutput,
        mergeBase, changedFiles, classification: classifyPaths(changedFiles),
      });
    }
  } else {
    baseRef = resolveBaseRef(repoRoot, basePreferred);
    if (!baseRef) {
      return buildResult('missing base ref; fail open', {
        failOpen: true, project, ref, base: baseForOutput,
      });
    }
    const mergeBaseResult = resolveMergeBaseSafe(repoRoot, baseRef);
    if (!mergeBaseResult.ok) {
      return buildResult(`${mergeBaseResult.reason.replace(/-/g, ' ')}; fail open`, {
        failOpen: true, project, ref, base: baseForOutput, mergeBase: mergeBaseResult.mergeBase,
      });
    }
    mergeBase = mergeBaseResult.mergeBase;
    try {
      changedFiles = getChangedFiles(repoRoot, mergeBase);
    } catch {
      return buildResult('cannot read changed files; fail open', {
        failOpen: true, project, ref, base: baseForOutput, mergeBase,
      });
    }
  }

  const classification = classifyPaths(changedFiles);
  const changedCount = changedFiles.length;

  if (classification.unknown.length > 0) {
    return buildResult('unclassified changed path; fail open', {
      failOpen: true, project, ref, base: baseForOutput, mergeBase, changedFiles, classification,
    });
  }

  if (classification.shared.length > 0) {
    return buildResult('shared or transitive input changed', {
      failOpen: false, project, ref, base: baseForOutput, mergeBase, changedFiles, classification,
    });
  }

  if (changedCount === 0) {
    return skipResult('no changed paths', {
      project, ref, base: baseForOutput, mergeBase, changedFiles, classification,
    });
  }

  if (project === 'web') {
    if (classification.web.length > 0) {
      return buildResult('web paths changed', {
        failOpen: false, project, ref, base: baseForOutput, mergeBase, changedFiles, classification,
      });
    }
    if (classification.api.length === changedCount) {
      return skipResult('API-only changes do not affect the web preview', {
        project, ref, base: baseForOutput, mergeBase, changedFiles, classification,
      });
    }
    return buildResult('mixed changed paths; fail open', {
      failOpen: true, project, ref, base: baseForOutput, mergeBase, changedFiles, classification,
    });
  }

  if (project === 'api') {
    if (classification.api.length > 0) {
      return buildResult('API paths changed', {
        failOpen: false, project, ref, base: baseForOutput, mergeBase, changedFiles, classification,
      });
    }
    if (classification.web.length === changedCount) {
      return skipResult('web-only changes do not affect the API preview', {
        project, ref, base: baseForOutput, mergeBase, changedFiles, classification,
      });
    }
    return buildResult('mixed changed paths; fail open', {
      failOpen: true, project, ref, base: baseForOutput, mergeBase, changedFiles, classification,
    });
  }

  return buildResult('unknown project; fail open', {
    failOpen: true, project, ref, base: baseForOutput, mergeBase, changedFiles, classification,
  });
}

export { decidePreviewBuild as shouldBuildPreview };
export { decidePreviewBuild as shouldBuild };
export { decidePreviewBuild as previewDecision };
export { decidePreviewBuild as evaluatePreview };
export { decidePreviewBuild as evaluatePreviewBuild };
export { decidePreviewBuild as runFilter };
export { decidePreviewBuild as filterPreview };
export { decidePreviewBuild as classifyPreviewBuild };
export { classifyPath as classifyChangedPath };
export { classifyPath as classifyFile };
export { classifyPath as classifyChangedFile };
export { classifyPaths as classifyChangedPaths };
export { classifyPaths as classifyFiles };

export default decidePreviewBuild;

async function main() {
  try {
    const { values } = parseArgs({
      options: {
        project: { type: 'string' },
        base: { type: 'string' },
        ref: { type: 'string' },
        provider: { type: 'string' },
        cwd: { type: 'string' },
        file: { type: 'string', multiple: true },
        files: { type: 'string' },
        'merge-base': { type: 'string' },
        'merge-base-count': { type: 'string' },
        shallow: { type: 'boolean' },
        ambiguous: { type: 'boolean' },
        json: { type: 'boolean' },
      },
      allowPositionals: true,
    });

    const cwd = values.cwd || process.cwd();
    const project = values.project || (values.positionals && values.positionals[0]);
    const changedFiles = values.file
      ? values.file.flatMap(value => String(value).split(',').map(item => item.trim()).filter(Boolean))
      : (values.files ? String(values.files).split(',').map(item => item.trim()).filter(Boolean) : undefined);

    const mergeBaseCount = values['merge-base-count'] != null
      ? Number(values['merge-base-count'])
      : undefined;

    const result = decidePreviewBuild({
      project,
      ref: values.ref,
      provider: values.provider,
      base: values.base,
      cwd,
      changedFiles,
      mergeBase: values['merge-base'],
      mergeBaseCount,
      ambiguous: values.ambiguous,
      isShallow: values.shallow,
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
