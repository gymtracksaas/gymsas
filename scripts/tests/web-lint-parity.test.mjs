import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('../../apps/web/', import.meta.url));

function lintFixture(t, source) {
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-web-lint-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'fixture.tsx');
  writeFileSync(file, source);
  const result = spawnSync(process.execPath, [join(web, 'node_modules/oxlint/bin/oxlint'), '--format=json', file], {
    cwd: web,
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  const payload = JSON.parse(result.stdout);
  return { status: result.status, diagnostics: payload.diagnostics, output: result.stdout + result.stderr };
}

function countDiagnostics(diagnostics, severity, code) {
  return diagnostics.filter(item => item.severity === severity && item.code === code).length;
}

test('web lint rejects typed JSON for dot and bracket access and explicit any', t => {
  const result = lintFixture(t, `
    export async function decode(response: Response, fallback: any) {
      const dot: string = await response.json();
      const bracket: string = await response["json"]();
      return dot || bracket || fallback;
    }
  `);
  assert.equal(result.status, 1, result.output);
  assert.equal(countDiagnostics(result.diagnostics, 'error', 'gymtrack(no-typed-json)'), 2, result.output);
  assert.equal(countDiagnostics(result.diagnostics, 'error', 'typescript(no-explicit-any)'), 1, result.output);
});

test('web lint accepts unknown payloads in either access syntax', t => {
  const result = lintFixture(t, `
    export async function decode(response: Response) {
      const dot: unknown = await response.json();
      const bracket: unknown = await response["json"]();
      return [dot, bracket];
    }
  `);
  assert.equal(result.status, 0, result.output);
  assert.equal(countDiagnostics(result.diagnostics, 'error', 'gymtrack(no-typed-json)'), 0, result.output);
});

test('web lint preserves Hooks and JSX key errors and Next and accessibility warnings', t => {
  const result = lintFixture(t, `
    import { useState } from "react";

    export function Gallery({ enabled }: { enabled: boolean }) {
      if (enabled) useState(0);
      return ["/banner.png"].map(src => <img src={src} />);
    }
  `);
  assert.equal(result.status, 1, result.output);
  assert.equal(countDiagnostics(result.diagnostics, 'error', 'react-hooks(rules-of-hooks)'), 1, result.output);
  assert.equal(countDiagnostics(result.diagnostics, 'error', 'react(jsx-key)'), 1, result.output);
  assert.equal(countDiagnostics(result.diagnostics, 'warning', 'next(no-img-element)'), 1, result.output);
  assert.equal(countDiagnostics(result.diagnostics, 'warning', 'jsx-a11y(alt-text)'), 1, result.output);
});

test('web lint warns about relative global location navigation and permits external navigation', t => {
  const result = lintFixture(t, `
    export function navigate(window: { location: Location }) {
      window.location.assign("/scoped");
    }
    export function navigateGlobal() {
      window.location.assign("/members");
      globalThis.location.assign("/members");
      window.location.assign("https://example.com");
    }
  `);
  assert.equal(result.status, 0, result.output);
  assert.equal(
    countDiagnostics(result.diagnostics, 'warning', 'next-compat(no-location-assign-relative-destination)'),
    2,
    result.output,
  );
});

test('web lint warns when a runtime variable is only used in a type query', t => {
  const result = lintFixture(t, `
    const sample = 1;
    export type Sample = typeof sample;
  `);
  assert.equal(result.status, 0, result.output);
  assert.equal(countDiagnostics(result.diagnostics, 'warning', 'eslint(no-unused-vars)'), 1, result.output);
});
