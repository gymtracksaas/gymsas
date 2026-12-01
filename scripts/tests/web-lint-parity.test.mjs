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
  const result = spawnSync(process.execPath, [join(web, 'node_modules/oxlint/bin/oxlint'), file], {
    cwd: web,
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  return { status: result.status, output: result.stdout + result.stderr };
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
  assert.equal(result.output.match(/gymtrack\(no-typed-json\)/g)?.length, 2, result.output);
  assert.match(result.output, /error typescript\(no-explicit-any\)/);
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
  assert.doesNotMatch(result.output, /no-typed-json/);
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
  assert.match(result.output, /error react-hooks\(rules-of-hooks\)/);
  assert.match(result.output, /error react\(jsx-key\)/);
  assert.match(result.output, /warning next\(no-img-element\)/);
  assert.match(result.output, /warning jsx-a11y\(alt-text\)/);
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
  assert.equal(result.output.match(/warning next-compat\(no-location-assign-relative-destination\)/g)?.length, 2, result.output);
});
