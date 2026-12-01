import { existsSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';

export function bashPath(platform = process.platform, env = process.env, exists = existsSync) {
  if (platform !== 'win32') return 'bash';
  const gitRoots = [env.ProgramFiles ?? 'C:/Program Files', env['ProgramFiles(x86)']]
    .filter(Boolean).map(directory => join(directory, 'Git'));
  if (env.LOCALAPPDATA) gitRoots.push(join(env.LOCALAPPDATA, 'Programs', 'Git'));
  for (const directory of (env.PATH ?? env.Path ?? '').split(';')) {
    const normalized = directory.replace(/^"|"$/g, '').replaceAll('\\', '/').replace(/\/$/, '');
    if (!win32.isAbsolute(normalized) || !/\/(?:bin|cmd)$/i.test(normalized)) continue;
    const gitRoot = /\/usr\/bin$/i.test(normalized) ? dirname(dirname(normalized)) : dirname(normalized);
    if (exists(join(gitRoot, 'git-bash.exe'))) gitRoots.push(gitRoot);
  }
  for (const directory of new Set(gitRoots)) {
    const gitBash = join(directory, 'bin', 'bash.exe');
    if (exists(gitBash)) return gitBash;
  }
  throw new Error('Native Git Bash is required; Windows Bash/WSL launchers are unsupported. Use Linux CI for Unix-only checks.');
}
