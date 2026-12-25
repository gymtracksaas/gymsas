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
