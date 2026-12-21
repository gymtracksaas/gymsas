import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export function pnpmPath() {
  const homes = [process.env.PNPM_HOME, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'pnpm')].filter(Boolean);
  const candidates = [
    ...homes.map(home => join(home, '.tools/pnpm/11.15.0/node_modules/pnpm/bin/pnpm.cjs')),
    process.env.npm_execpath,
    ...(process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':').flatMap(path => [
      join(path, 'node_modules/pnpm/bin/pnpm.cjs'), join(path, 'pnpm.cjs'),
      ...(existsSync(join(path, 'pnpm')) ? [realpathSync(join(path, 'pnpm'))] : []),
    ]),
  ];
  for (const path of candidates) {
    if (!path || !/pnpm\.(?:c?js|mjs)$/.test(path) || !existsSync(path)) continue;
    if (execFileSync(process.execPath, [path, '--version'], { encoding: 'utf8' }).trim() === '11.15.0') return path;
  }
  throw new Error('Install pnpm 11.15.0 and run through pnpm qa:journeys or pnpm qa:prove.');
}
