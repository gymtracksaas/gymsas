import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const git = (...args) => {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  return { status: result.status, text: result.stdout?.trim() ?? '' };
};

function hasOwnHooks() {
  const directory = resolve(git('rev-parse', '--git-path', 'hooks').text);
  return existsSync(directory) && readdirSync(directory).some((name) => !name.endsWith('.sample'));
}

const root = git('rev-parse', '--show-prefix');
if (!process.env.CI && !process.env.VERCEL && root.status === 0 && root.text === ''
  && git('config', '--get', 'core.hooksPath').status === 1 && !hasOwnHooks()) {
  git('config', 'core.hooksPath', '.githooks');
}
