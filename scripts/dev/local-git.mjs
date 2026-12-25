import { spawnSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';

const gitPaths = {
  win32: ['C:/Program Files/Git/cmd/git.exe', 'C:/Program Files (x86)/Git/cmd/git.exe'],
  darwin: ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git'],
};

function isExecutable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function runLocalGit(args, options) {
  const git = (gitPaths[process.platform] ?? ['/usr/bin/git', '/bin/git', '/usr/local/bin/git']).find(isExecutable);
  return git ? spawnSync(git, args, options) : { status: null, stdout: null };
}

export function git(cwd, args) {
  const result = runLocalGit(args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr?.trim() || 'Git unavailable or terminated.');
  return result.stdout;
}

export function resolveCommit(cwd, revision) {
  const oid = git(cwd, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]).trim();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) throw new Error('Expected a Git commit ID.');
  return oid;
}
