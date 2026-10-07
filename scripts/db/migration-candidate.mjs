import { runTrustedProcess } from '../ci/trusted-process.mjs';

const gitTimeoutMs = 15000;
// An overflowing status buffer must fail closed instead of truncating into an
// apparently clean result.
const gitMaxBuffer = 8 * 1024 * 1024;
const detachedHead = 'HEAD';
const maxReportedPaths = 5;
const maxReportedPathLength = 80;

// Only this module authors these messages, so `operatorMessage` is the single
// surface the entry point is allowed to print; every other failure stays
// suppressed and secret-free.
function candidateError(message) {
  const error = new Error(message);
  error.operatorMessage = message;
  return error;
}

function changedPaths(porcelain) {
  return porcelain.split('\n').filter(line => line.trim() !== '');
}

// Porcelain v1 paths start after the two status columns. Control characters are
// stripped so a crafted filename cannot emit terminal escapes into the console.
function printablePath(line) {
  const printable = line.slice(3).replace(/[^\x20-\x7e]/g, '?');
  return printable.length > maxReportedPathLength
    ? `${printable.slice(0, maxReportedPathLength - 3)}...`
    : printable;
}

function dirtyTreeError(paths) {
  const shown = paths.slice(0, maxReportedPaths).map(printablePath).join(', ');
  const remaining = paths.length - maxReportedPaths;
  return candidateError('Manual DEV migration requires a clean working tree; staged, unstaged and untracked changes must be committed first: '
    + `${shown}${remaining > 0 ? `, and ${remaining} more` : ''}.`);
}

export function buildCandidate({ sha, branch, porcelain }) {
  const commit = typeof sha === 'string' ? sha.trim() : '';
  if (!/^[0-9a-f]{40}$/i.test(commit)) {
    throw candidateError('Manual DEV migration requires a readable full Git HEAD commit.');
  }
  if (typeof porcelain !== 'string') {
    throw candidateError('Manual DEV migration could not read Git working-tree status.');
  }
  const paths = changedPaths(porcelain);
  if (paths.length > 0) throw dirtyTreeError(paths);
  const name = typeof branch === 'string' ? branch.trim() : '';
  return { sha: commit.toLowerCase(), branch: name === '' || name === detachedHead ? null : name, workingTreeClean: true };
}

// buildCandidate re-proves cleanliness; the compared identity is the HEAD
// commit, because that is the content the reviewed SQL bytes come from.
export function assertCandidateUnchanged(captured, current) {
  const next = buildCandidate(current);
  if (next.sha !== captured.sha) {
    throw candidateError('Manual DEV migration candidate HEAD moved during preparation; no SQL was applied. Restore the reviewed commit and retry.');
  }
  return next;
}

function gitOutput(run, args, cwd) {
  try {
    return String(run('git', args, { cwd, encoding: 'utf8', timeout: gitTimeoutMs,
      maxBuffer: gitMaxBuffer, stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch {
    // Subprocess stderr can quote repository paths; it never reaches the console.
    throw candidateError('Manual DEV migration could not read Git candidate state; no SQL was applied.');
  }
}

export function readCandidateState({ cwd = process.cwd(), run = runTrustedProcess } = {}) {
  return {
    sha: gitOutput(run, ['rev-parse', 'HEAD'], cwd).trim(),
    branch: gitOutput(run, ['rev-parse', '--abbrev-ref', 'HEAD'], cwd).trim(),
    porcelain: gitOutput(run, ['status', '--porcelain=v1', '--untracked-files=all'], cwd),
  };
}
