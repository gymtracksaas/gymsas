import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedPaths } from './checks-changed.mjs';
import { git } from './local-git.mjs';

const root = resolve(import.meta.dirname, '../..');
const web = 'apps/web/';
const MAX_TARGETS = 200;
const lintConfiguration = /^(?:apps\/web\/(?:.+\/)?)?(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.gitignore|\.eslintignore|\.oxlintrc[^/]*|oxlint[^/]*|tsconfig[^/]*\.json)$/;
const possibleRoute = /^apps\/web\/(?:src\/)?(?:app|pages)\/(?!(?:.+\/)?_).+\.[jt]sx?$/;
const lintable = /\.(?:[cm]?[jt]s|[jt]sx)$/;

export function webLintTargets(cwd, base) {
  const { mergeBase, paths } = changedPaths(cwd, base);
  if (paths.some(path => lintConfiguration.test(path))) return null;
  const targets = paths.filter(path => path.startsWith(web) && lintable.test(path) && existsSync(resolve(cwd, path)));
  if (targets.length > MAX_TARGETS) return null;
  const routes = targets.filter(path => possibleRoute.test(path));
  if (routes.length) {
    const known = new Set(git(cwd, ['--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', mergeBase, '--', ...routes]).split('\0'));
    if (routes.some(path => !known.has(path))) return null;
  }
  return targets.map(path => path.slice(web.length));
}

function main() {
  const targets = webLintTargets(root, process.env.GYMTRACK_DIFF_BASE || 'origin/develop');
  if (targets?.length === 0) {
    console.log('No changed web source files to lint.');
    return 0;
  }
  console.log(targets ? `Linting ${targets.length} changed web file(s). CI lints all of them.` : 'Linting all web files because lint inputs changed, a route file was added or the change is large.');
  const manifest = createRequire(resolve(root, web, 'package.json')).resolve('oxlint/package.json');
  const result = spawnSync(process.execPath, [resolve(dirname(manifest), 'bin/oxlint'), ...(targets ? ['--', ...targets] : [])], { cwd: resolve(root, web), stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
