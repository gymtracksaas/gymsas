import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function bashPath(platform = process.platform, env = process.env, exists = existsSync) {
  if (platform !== 'win32') return 'bash';
  const gitBash = join(env.ProgramFiles ?? 'C:/Program Files', 'Git', 'bin', 'bash.exe');
  if (exists(gitBash)) return gitBash;
  throw new Error('Native Git Bash is required; Windows Bash/WSL launchers are unsupported. Use Linux CI for Unix-only checks.');
}
