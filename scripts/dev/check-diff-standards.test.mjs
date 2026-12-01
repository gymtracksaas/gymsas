import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  changedLines,
  commentViolations,
  cssImportViolations,
  isAllowedComment,
  overflowViolations,
  runCheckDiffStandards,
} from './check-diff-standards.mjs';

test('comment guard flags explanatory comments on changed lines and ignores strings/templates', () => {
  const source = [
    'const url = "https://example.com//not-a-comment";',
    'const templ = `https://example.com/${a}/${b}`;',
    'const multi = `line 1',
    'line 2`;',
    'const value = 1; // explain',
  ].join('\n');
  assert.deepEqual(commentViolations(source, new Set([1, 2, 3, 4])), []);
  assert.deepEqual(commentViolations(source, new Set([5]), 'a.ts'), ['a.ts:5: explanatory comment']);
});

test('comment guard allows directives and shebangs', () => {
  assert.equal(isAllowedComment('// eslint-disable-next-line'), true);
  assert.equal(isAllowedComment('#!/usr/bin/env node'), true);
  const source = '#!/usr/bin/env node\n// eslint-disable-next-line\nconst value = 1;\n';
  assert.deepEqual(commentViolations(source, new Set([2])), []);
});

test('comment guard flags TODO comments', () => {
  const source = '// TODO: fix later\nconst value = 1;\n';
  assert.deepEqual(commentViolations(source, new Set([1]), 'b.ts'), ['b.ts:1: TODO/FIXME comment']);
});

test('css import guard rejects @ui-sdk imports', () => {
  const violations = cssImportViolations('@import "@ui-sdk/styles";\n', 'globals.css');
  assert.equal(violations.length, 1);
});

test('overflow guard rejects missing relative when sr-only is a descendant', () => {
  const source = 'export function T() { return <div className="overflow-x-auto"><span className="sr-only">x</span></div>; }';
  assert.equal(overflowViolations(source, 'test.tsx').length, 1);
});

test('overflow guard allows relative on the scroll container or an enclosing parent', () => {
  const direct = 'export function T() { return <div className="relative overflow-x-auto"><span className="sr-only">x</span></div>; }';
  const wrapped = 'export function T() { return <div className="relative overflow-hidden"><div className="overflow-x-auto"><span className="sr-only">x</span></div></div>; }';
  assert.equal(overflowViolations(direct, 'test.tsx').length, 0);
  assert.equal(overflowViolations(wrapped, 'test.tsx').length, 0);
});


test('comment guard detects comments inside empty blocks via getChildren', () => {
  const source = 'function f() { // TODO }';
  assert.deepEqual(commentViolations(source, new Set([1]), 'c.ts'), ['c.ts:1: TODO/FIXME comment']);
});

test('overflow guard does not treat hover:relative or sm:relative as containment', () => {
  const source = 'export function T() { return <div className="hover:relative overflow-x-auto"><span className="sr-only">x</span></div>; }';
  assert.equal(overflowViolations(source, 'test.tsx').length, 1);
  const source2 = 'export function T() { return <div className="sm:relative overflow-x-auto"><span className="sr-only">x</span></div>; }';
  assert.equal(overflowViolations(source2, 'test.tsx').length, 1);
});

test('css import guard strips comments and matches url variants', () => {
  const source = '/* @import "@ui-sdk/styles"; */\n@import url("@ui-sdk/styles");\n@import url(\'@ui-sdk/styles\');\n@import url(@ui-sdk/styles);\n';
  const violations = cssImportViolations(source, 'globals.css');
  assert.equal(violations.length, 3);
});

function gitFixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'gymtrack-standards-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const put = (path, source) => {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  };
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  };
  git('init', '-q');
  return { cwd, git, put, commit };
}

test('missing merge base makes the standards CLI fail closed', () => {
  const cli = fileURLToPath(new URL('./check-diff-standards.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--base', 'refs/heads/missing-standards-fixture'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cannot resolve Git merge base against refs\/heads\/missing-standards-fixture/);
});

test('non-ASCII and C-quoted paths retain final working-tree changed lines', t => {
  const f = gitFixture(t);
  const files = ['apps/api/src/mémber.ts', ...(process.platform === 'win32' ? [] : ['apps/api/src/quoted"member.ts'])];
  for (const file of files) f.put(file, 'const value = 1;\n');
  f.commit();
  f.git('config', 'core.quotepath', 'true');
  for (const file of files) f.put(file, 'const value = 1; // explanatory\n');
  const lines = changedLines(f.cwd, 'HEAD');
  for (const file of files) assert.deepEqual([...lines.get(file)], [1]);
  assert.equal(runCheckDiffStandards(['--base', 'HEAD'], f.cwd, {}), 1);
});

test('API-only diffs skip the web guards locally, while web changes, full mode and CI scan all TSX', t => {
  const f = gitFixture(t);
  f.put('apps/web/src/existing.tsx', '<div className="overflow-x-auto"><span className="sr-only" /></div>');
  f.put('apps/api/src/service.ts', 'const value = 1;');
  f.commit();
  f.put('apps/api/src/service.ts', 'const value = 2;');
  const base = ['--base', 'HEAD'];
  assert.equal(runCheckDiffStandards(base, f.cwd, {}), 0);
  assert.equal(runCheckDiffStandards([...base, '--full'], f.cwd, {}), 1);
  assert.equal(runCheckDiffStandards(base, f.cwd, { CI: 'true' }), 1);
  f.put('apps/web/package.json', '{}');
  assert.equal(runCheckDiffStandards(base, f.cwd, {}), 1);
});

test('a readable base with a corrupt Git index fails to read the diff', t => {
  const f = gitFixture(t);
  f.put('source.ts', 'const value = 1;');
  f.commit();
  f.put('.git/index', 'invalid index');
  assert.throws(() => changedLines(f.cwd, 'HEAD'), /Cannot read Git diff against HEAD/);
});

test('suppressed text diffs in .gitattributes fail closed for source files', t => {
  const f = gitFixture(t);
  f.put('.gitattributes', '*.ts -diff\n');
  const files = ['source.ts', ...(process.platform === 'win32' ? [] : ['line\nbreak.ts'])];
  for (const file of files) f.put(file, 'const value = 1;\n');
  f.commit();
  for (const file of files) {
    f.put(file, 'const value = 1; // explanatory\n');
    assert.throws(() => changedLines(f.cwd, 'HEAD'), /Git suppressed text diff/);
    f.put(file, 'const value = 1;\n');
  }
});

test('GYMTRACK_DIFF_BASE overrides the default base when --base is omitted', t => {
  const f = gitFixture(t);
  f.put('source.ts', 'const value = 1;\n');
  f.commit();
  f.put('source.ts', 'const value = 1; // explanatory\n');
  assert.equal(runCheckDiffStandards([], f.cwd, { GYMTRACK_DIFF_BASE: 'HEAD' }), 1);
  f.put('source.ts', 'const value = 2;\n');
  assert.equal(runCheckDiffStandards([], f.cwd, { GYMTRACK_DIFF_BASE: 'HEAD' }), 0);
});
