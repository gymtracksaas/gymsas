import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertBuildOutputs, buildOutputs } from '../qa/build-provenance.mjs';

test('reuse rejects changed compiled trees and dependency installation records', () => {
  const root = mkdtempSync(join(tmpdir(), 'journey-provenance-'));
  try {
    for (const dir of ['apps/api/dist/nested', 'apps/web/.next/server/chunks', 'node_modules', 'apps/api/node_modules', 'apps/web/node_modules']) mkdirSync(join(root, dir), { recursive: true });
    for (const file of ['apps/api/dist/main.js', 'apps/api/dist/nested/module.js', 'apps/web/.next/BUILD_ID', 'apps/web/.next/server/chunks/chunk.js', 'pnpm-lock.yaml', 'node_modules/.modules.yaml']) writeFileSync(join(root, file), 'original');
    const stamp = buildOutputs(root);
    assert.deepEqual(buildOutputs(root), stamp);
    assert.doesNotThrow(() => assertBuildOutputs(root, stamp));
    assert.throws(() => assertBuildOutputs(root, undefined), /changed/);
    mkdirSync(join(root, 'apps/web/.next/cache'), { recursive: true });
    writeFileSync(join(root, 'apps/web/.next/cache/runtime'), 'mutable runtime cache');
    mkdirSync(join(root, 'apps/web/.next/server/route-cache'), { recursive: true });
    writeFileSync(join(root, 'apps/web/.next/server/route-cache/login.html'), 'runtime page cache');
    assert.doesNotThrow(() => assertBuildOutputs(root, stamp));
    for (const file of ['apps/api/dist/nested/module.js', 'apps/web/.next/server/chunks/chunk.js', 'node_modules/.modules.yaml']) {
      writeFileSync(join(root, file), 'changed');
      assert.notDeepEqual(buildOutputs(root), stamp);
      assert.throws(() => assertBuildOutputs(root, stamp), /changed/);
      writeFileSync(join(root, file), 'original');
    }
    unlinkSync(join(root, 'apps/api/dist/nested/module.js'));
    assert.throws(() => assertBuildOutputs(root, stamp), /changed/);
    writeFileSync(join(root, 'apps/api/dist/nested/module.js'), 'original');
    assert.doesNotThrow(() => assertBuildOutputs(root, stamp));
    writeFileSync(join(root, 'node_modules/.package-map.json'), 'changed dependency graph');
    assert.throws(() => assertBuildOutputs(root, stamp), /changed/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reuse rejects linked compiled output', () => {
  const root = mkdtempSync(join(tmpdir(), 'journey-dependency-links-'));
  try {
    for (const dir of ['apps/api/dist', 'apps/web/.next', 'node_modules', 'apps/api/node_modules', 'apps/web/node_modules', 'dependency']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lock');
    writeFileSync(join(root, 'dependency/index.js'), 'original');
    const stamp = buildOutputs(root);
    assert.doesNotThrow(() => assertBuildOutputs(root, stamp));
    symlinkSync(join(root, 'dependency'), join(root, 'apps/api/dist/linked'), 'junction');
    assert.throws(() => assertBuildOutputs(root, stamp), /Unexpected symlink/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
