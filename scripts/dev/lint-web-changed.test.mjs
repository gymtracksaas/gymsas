import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webLintTargets } from './lint-web-changed.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'gymtrack web lint '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const put = (file, text = 'fixture') => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  git('init', '--quiet');
  for (const file of ['apps/web/package.json', 'apps/web/src/app/[id]/page.tsx', 'apps/web/src/old.ts', 'apps/web/src/card.tsx']) put(file);
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'base');
  return { root, put, targets: () => webLintTargets(root, 'HEAD') };
}

test('only existing changed web source files are linted', t => {
  const f = fixture(t);
  assert.deepEqual(f.targets(), []);
  f.put('apps/web/src/app/[id]/page.tsx', 'edited');
  f.put('apps/web/src/app/(group)/_components/new card.tsx');
  f.put('apps/web/--ignore-pattern=card.tsx');
  f.put('apps/web/src/styles.css');
  f.put('apps/api/src/main.ts');
  f.put('apps/api/package.json');
  rmSync(join(f.root, 'apps/web/src/old.ts'));
  renameSync(join(f.root, 'apps/web/src/card.tsx'), join(f.root, 'apps/web/src/renamed.tsx'));
  assert.deepEqual(f.targets(), ['--ignore-pattern=card.tsx', 'src/app/(group)/_components/new card.tsx', 'src/app/[id]/page.tsx', 'src/renamed.tsx']);
});

test('changes that can affect other files lint every web file', t => {
  for (const file of [
    'package.json', 'pnpm-lock.yaml', '.gitignore', 'apps/web/package.json', 'apps/web/.oxlintrc.json',
    'apps/web/oxlint-plugin.mjs', 'apps/web/tsconfig.json', 'apps/web/src/app/page.tsx', 'apps/web/src/app/[other]/route.ts',
    'apps/web/src/app/[id]/settings.tsx', 'apps/web/src/lib/.oxlintrc.json', 'apps/web/src/.gitignore',
  ]) {
    const f = fixture(t);
    f.put('apps/web/src/card.tsx', 'edited');
    f.put(file, 'edited');
    assert.equal(f.targets(), null, file);
  }
});

test('a very large change lints every web file', t => {
  const f = fixture(t);
  for (let index = 0; index < 200; index += 1) f.put(`apps/web/src/many/${index}.ts`);
  assert.equal(f.targets().length, 200);
  f.put('apps/web/src/card.tsx', 'edited');
  assert.equal(f.targets(), null);
});

test('real Oxlint reads option-like file names as files and still reports their neighbours', t => {
  const f = fixture(t);
  for (const folder of ['dev', 'qa', 'db']) {
    cpSync(new URL(`../${folder}`, import.meta.url), join(f.root, 'scripts', folder), { recursive: true });
  }
  f.put('apps/web/.oxlintrc.json', '{}');
  f.put('apps/web/package.json', '{}');
  f.put('.gitignore', 'node_modules\n');
  symlinkSync(fileURLToPath(new URL('../../apps/web/node_modules', import.meta.url)), join(f.root, 'apps/web/node_modules'), 'junction');
  execFileSync('git', ['add', '.'], { cwd: f.root });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'setup'], { cwd: f.root });
  const lint = () => spawnSync(process.execPath, [join(f.root, 'scripts/dev/lint-web-changed.mjs')], {
    cwd: f.root, encoding: 'utf8', env: { ...process.env, GYMTRACK_DIFF_BASE: 'HEAD' },
  });
  f.put('apps/web/src/(group)/[id]/good file.ts', 'export const ok = 1;\n');
  f.put('apps/web/--ignore-pattern=bad.ts', 'export const named = 1;\n');
  const clean = lint();
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  f.put('apps/web/src/(group)/[id]/bad.ts', 'const = 1;\n');
  const broken = lint();
  assert.equal(broken.status, 1, broken.stdout + broken.stderr);
  assert.match(broken.stdout, /Linting 3 changed web file/);
  assert.match(broken.stdout, /bad\.ts/);
});
