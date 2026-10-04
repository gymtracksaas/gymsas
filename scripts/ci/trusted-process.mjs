import { execFileSync } from 'node:child_process';
import { isAbsolute } from 'node:path';

const windows = process.platform === 'win32';
const executables = {
  git: windows ? 'C:/Program Files/Git/cmd/git.exe' : '/usr/bin/git',
  node: process.execPath,
  sops: '/usr/local/bin/sops',
  bash: windows ? 'C:/Program Files/Git/bin/bash.exe' : '/usr/bin/bash',
};
const trustedPath = windows
  ? 'C:\\Windows\\System32;C:\\Program Files\\Git\\cmd;C:\\Program Files\\Git\\mingw64\\bin'
  : '/usr/local/bin:/usr/bin:/bin';

export function runTrustedProcess(program, args, options = {}) {
  const executable = executables[program];
  if (!executable || !isAbsolute(executable)) throw new Error('Unapproved executable.');
  return execFileSync(executable, args, {
    ...options, shell: false,
    env: { ...process.env, ...options.env, PATH: trustedPath },
  });
}
