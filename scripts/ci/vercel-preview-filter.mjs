import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const REPO = 'trackgym101/gymsas';
const REQUIRED_KEYS = ['event', 'project', 'repository', 'mrId', 'sourceRef', 'sourceSha', 'targetRef', 'targetSha'];

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
}

function isFullSha(value) {
  return /^[0-9a-f]{40}$/i.test(String(value || ''));
}

function normalizedBranch(ref) {
  return String(ref || '').trim().replace(/^refs\/(heads|remotes\/origin)\//, '').replace(/^origin\//, '').toLowerCase();
}

function nativeRepoMatches(env, repoRoot) {
  const owner = String(env.VERCEL_GIT_REPO_OWNER || '').trim();
  const slug = String(env.VERCEL_GIT_REPO_SLUG || '').trim();
  if (owner && slug) return `${owner}/${slug}` === REPO;
  try {
    const url = git(repoRoot, ['remote', 'get-url', 'origin']).trim();
    const match = url.match(/[:/]([^/:]+)\/([^/]+?)(?:\.git)?$/);
    if (match) return `${match[1]}/${match[2]}` === REPO;
  } catch {}
  return true;
}

function run(project) {
  const env = process.env;
  let binding = null;
  try { binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING); } catch {}
  const keysOk = binding && typeof binding === 'object' && !Array.isArray(binding) &&
    Object.keys(binding).length === REQUIRED_KEYS.length &&
    REQUIRED_KEYS.every((key) => typeof binding[key] === 'string');
  if (!keysOk) return build('invalid trusted preview binding');
  if (binding.event !== 'gitlab-merge-request-preview') return build('invalid preview event');
  if (binding.project !== project) return build('project mismatch');
  if (binding.repository !== REPO) return build('repository mismatch');
  if (!/^[1-9][0-9]*$/.test(binding.mrId)) return build('invalid merge request id');
  if (!isFullSha(binding.sourceSha) || !isFullSha(binding.targetSha)) return build('invalid commit sha');
  if (String(env.VERCEL_GIT_PROVIDER || '').trim().toLowerCase() !== 'gitlab') return build('provider mismatch');
  if (String(env.VERCEL_ENV || '').trim().toLowerCase() !== 'preview') return build('not a preview deployment');
  const nativeMrId = String(env.VERCEL_GIT_PULL_REQUEST_ID || '').trim();
  if (!nativeMrId || nativeMrId !== binding.mrId) return build('merge request id mismatch');
  const nativeRef = String(env.VERCEL_GIT_COMMIT_REF || '').trim();
  const nativeSha = String(env.VERCEL_GIT_COMMIT_SHA || '').trim();
  if (!nativeRef || nativeRef !== binding.sourceRef || !isFullSha(nativeSha) || nativeSha.toLowerCase() !== binding.sourceSha.toLowerCase()) return build('source metadata mismatch');

  const branch = normalizedBranch(binding.sourceRef);
  if (branch === 'develop' || branch === 'main' || branch === 'master') return build('protected branch always builds');

  let repoRoot;
  try { repoRoot = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim(); } catch { return build('cannot resolve repository root'); }
  if (!repoRoot) return build('cannot resolve repository root');
  if (!nativeRepoMatches(env, repoRoot)) return build('repository identity mismatch');

  let headSha;
  try { headSha = git(repoRoot, ['rev-parse', '--verify', '--end-of-options', 'HEAD']).trim(); } catch { return build('cannot resolve HEAD'); }
  if (headSha.toLowerCase() !== binding.sourceSha.toLowerCase()) return build('HEAD does not match source SHA');

  let shallow;
  try { shallow = git(repoRoot, ['rev-parse', '--is-shallow-repository']).trim(); } catch { return build('cannot probe repository depth'); }
  if (shallow !== 'false') return build('shallow repository');

  const targetRef = binding.targetRef;
  if (!/^refs\/(heads|remotes)\//.test(targetRef)) return build('target ref is not fully qualified');
  try { git(repoRoot, ['check-ref-format', targetRef]); } catch { return build('invalid target ref'); }

  let targetCommit;
  try { targetCommit = git(repoRoot, ['rev-parse', '--verify', '--end-of-options', `${targetRef}^{commit}`]).trim(); } catch { return build('unresolved target ref'); }
  if (targetCommit.toLowerCase() !== binding.targetSha.toLowerCase()) return build('target SHA mismatch');

  let basesRaw;
  try { basesRaw = git(repoRoot, ['merge-base', '--all', binding.sourceSha, binding.targetSha]).trim(); } catch { return build('missing merge base'); }
  const bases = basesRaw.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  if (bases.length !== 1 || !isFullSha(bases[0])) return build('ambiguous merge base');
  const mergeBase = bases[0];

  let diffRaw;
  try { diffRaw = git(repoRoot, ['diff', '--name-only', '--no-renames', '-z', mergeBase, binding.sourceSha]); } catch { return build('cannot read changed paths'); }
  const files = diffRaw.split('\0').filter((value) => value !== '');
  if (files.length === 0) return build('no changed paths');

  const opposite = project === 'web' ? 'apps/api' : 'apps/web';
  const allOpposite = files.every((file) => file === opposite || file.startsWith(`${opposite}/`));
  if (allOpposite) return skip('unaffected preview paths');
  return build('changed paths affect this project');
}

function build(reason) {
  console.log(`Vercel preview filter: BUILD (${reason}) [buildCpuAvoided=false, deploymentSlotAvoided=false]`);
  return 1;
}

function skip(reason) {
  console.log(`Vercel preview filter: SKIP (${reason}) [buildCpuAvoided=true, deploymentSlotAvoided=false]`);
  return 0;
}

try {
  const { values } = parseArgs({ options: { project: { type: 'string' } }, strict: true });
  const project = values.project;
  if (project !== 'web' && project !== 'api') throw new Error('Missing --project web|api');
  process.exitCode = run(project);
} catch (error) {
  console.error(`Vercel preview filter: BUILD (fail-open: ${error?.message || error}) [buildCpuAvoided=false, deploymentSlotAvoided=false]`);
  process.exitCode = 1;
}
