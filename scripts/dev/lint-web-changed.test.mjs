import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { webLintTargets } from './lint-web-changed.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'gymtrack web lint '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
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
  f.put('apps/web/src/app/[id]/new card.tsx');
  f.put('apps/web/src/styles.css');
  f.put('apps/api/src/main.ts');
  f.put('apps/api/package.json');
  rmSync(join(f.root, 'apps/web/src/old.ts'));
  assert.deepEqual(f.targets(), ['src/app/[id]/new card.tsx', 'src/app/[id]/page.tsx']);
});

test('changes that can affect other files lint every web file', t => {
  for (const file of [
    'package.json', 'pnpm-lock.yaml', '.gitignore', 'apps/web/package.json', 'apps/web/.oxlintrc.json',
    'apps/web/oxlint-plugin.mjs', 'apps/web/tsconfig.json', 'apps/web/src/app/page.tsx', 'apps/web/src/app/[other]/route.ts',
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
