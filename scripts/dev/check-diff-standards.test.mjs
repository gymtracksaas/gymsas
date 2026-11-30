import test from 'node:test';
import assert from 'node:assert/strict';
import {
  commentViolations,
  cssImportViolations,
  isAllowedComment,
  overflowViolations,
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
