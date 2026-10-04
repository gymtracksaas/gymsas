import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function bashPath() {
  const gitBash = join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'bin', 'bash.exe');
  return process.platform === 'win32' && existsSync(gitBash) ? gitBash : 'bash';
}
