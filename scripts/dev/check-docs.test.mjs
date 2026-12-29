import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { BYTE_BUDGETS, affectedFindings, checkDocs, main, parseMarkdown, slug } from './check-docs.mjs';
import { git } from './local-git.mjs';

const repository = resolve(import.meta.dirname, '../..');
const valid = {
  'AGENTS.md': '# Guide\n\n## Start here\n\nSee [guide](docs/guide.md#set-up--run) and [scripts](scripts/).\n',
  'CLAUDE.md': '@AGENTS.md\n',
  'docs/guide.md': '# Guide\n\n## Set up & run\n\n[Back](../AGENTS.md#start-here), [root](/AGENTS.md), [here](#guide)\n\nRun `pnpm lint:docs` or `node scripts/run.mjs`.\n',
  '.agents/skills/ship/SKILL.md': '---\nname: ship\ndescription: Ship a change.\n---\n\n# Ship\n',
  'scripts/run.mjs': 'export {};\n',
  'package.json': '{"name":"root","scripts":{"lint:docs":"true"}}',
};

function fixture(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'check-docs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, ['init', '-q', '-b', 'develop']);
  const put = (path, content) => {
    if (content === null) return rmSync(join(root, path));
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  for (const [path, content] of Object.entries({ ...valid, ...overrides })) if (content !== null) put(path, content);
  const commit = () => {
    git(root, ['add', '-A']);
    git(root, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture']);
  };
  return { root, put, commit };
}

const report = (t, overrides) => checkDocs(fixture(t, overrides).root).findings
  .map(({ level, file, line, message }) => `${level} ${file}:${line} ${message}`);

test('valid links, anchors, imports, skills and commands produce no findings', t => {
  const result = checkDocs(fixture(t).root);
  assert.deepEqual(result.findings, []);
  assert.equal(result.documents, 4);
  assert.equal(result.links, 5);
});

for (const [name, markdown, message] of [
  ['missing file', '[x](missing.md)', 'link target does not exist: missing.md'],
  ['wrong letter case', '[x](Guide.md)', 'link target does not exist: Guide.md'],
  ['missing anchor', '[x](guide.md#absent)', 'anchor does not exist: guide.md#absent'],
  ['missing local anchor', '[x](#absent)', 'anchor does not exist: #absent'],
  ['missing image', '![x](missing.png "Title")', 'link target does not exist: missing.png'],
  ['missing reference target', '[x][ref]\n\n[ref]: missing.md', 'link target does not exist: missing.md'],
  ['missing HTML target', '<img alt="x" src="missing.png">', 'link target does not exist: missing.png'],
  ['repository escape', '[x](../../outside.md)', 'link leaves the repository: ../../outside.md'],
  ['machine path', '[x](file:///tmp/a.md)', 'link uses a local machine path: file:///tmp/a.md'],
  ['bad encoding', '[x](%ZZ.md)', 'link has invalid URL encoding: %ZZ.md'],
  ['empty target', '[x]()', 'link has no target'],
  ['open fence', '```sh\n[x](missing.md)', 'code fence is not closed'],
]) {
  test(`rejects a ${name}`, t => {
    const findings = checkDocs(fixture(t, { 'docs/bad.md': `Text\n\n${markdown}\n` }).root).findings;
    assert.equal(findings.length, 1);
    assert.equal(findings[0].level, 'error');
    assert.equal(findings[0].message, message);
    assert.equal(findings[0].line, markdown.includes('[ref]') ? 5 : 3);
  });
}

test('ignores links in code, comments and external addresses', () => {
  const { links } = parseMarkdown('`[a](a.md)` ``[b](`b`.md)``\n<!-- [c](c.md) -->\n~~~md\n[d](d.md)\n~~~\n   ```md\n   [e](e.md)\n   ```\n[f](<f g.md>) [h](h_(1).md)\n');
  assert.deepEqual(links.map(({ target }) => target), ['f g.md', 'h_(1).md']);
});

test('external links are not requested or reported', t => {
  assert.deepEqual(report(t, { 'docs/web.md': '[a](https://example.invalid/x) [b](mailto:a@example.invalid) [c](//example.invalid)\n' }), []);
});

test('heading anchors follow GitHub rules', () => {
  assert.equal(slug('Phase 1 — Pre-merge gate (`develop` → `main`)'), 'phase-1--pre-merge-gate-develop--main');
  assert.equal(slug('`GET /items/{itemId}` and [a link](x.md)'), 'get-itemsitemid-and-a-link');
  assert.equal(slug('_Très_ snake_case'), 'très-snake_case');
  const { anchors } = parseMarkdown('---\ntitle: x\n---\n# Same\n## Same ##\n## Same-1\nSetext\n---\n<a id="custom"></a>\n```\n# hidden\n```\n<!--\n# comment\n-->\n');
  assert.deepEqual([...anchors], ['same', 'same-1', 'same-1-1', 'setext', 'custom']);
});

test('rejects broken instruction imports', t => {
  assert.deepEqual(report(t, { 'CLAUDE.md': '# Copy\n' }), ['error CLAUDE.md:1 must contain only @AGENTS.md']);
  assert.deepEqual(report(t, { 'CLAUDE.md': null }), ['error AGENTS.md:1 adjacent CLAUDE.md is missing']);
  assert.deepEqual(report(t, { 'apps/web/CLAUDE.md': '@AGENTS.md\n' }), ['error apps/web/CLAUDE.md:1 import target is missing: apps/web/AGENTS.md']);
});

test('rejects invalid skill metadata', t => {
  const path = '.agents/skills/ship/SKILL.md';
  const skill = content => report(t, { [path]: content }).map(item => item.replace(`error ${path}:1 `, ''));
  assert.deepEqual(skill('# Ship\n'), ['skill metadata must start the file between --- lines']);
  assert.deepEqual(skill('---\nname: other\ndescription: Text\n---\n'), ['skill name "other" must match its directory "ship"']);
  assert.deepEqual(skill('---\nname: ship\ndescription:\n---\n'), ['skill description is missing']);
  assert.deepEqual(skill(`---\nname: ship\ndescription: ${'x'.repeat(1025)}\n---\n`), ['skill description has 1025 characters; the limit is 1024']);
  assert.deepEqual(skill('---\nname: "ship"\ndescription: >-\n  Folded\n  text\n---\n'), []);
  assert.deepEqual(report(t, { [path]: null, '.agents/skills/ship/notes.txt': 'x' }), ['error .agents/skills/ship/notes.txt:1 skill entry is missing: .agents/skills/ship/SKILL.md']);
});

test('byte budgets and command drift warn without failing', t => {
  const { root } = fixture(t, {
    'AGENTS.md': `# Guide\n\n## Start here\n\n${'é'.repeat(BYTE_BUDGETS.instructions / 2)}\n`,
    'apps/web/AGENTS.md': `${'x'.repeat(BYTE_BUDGETS.chain)}`,
    'apps/web/CLAUDE.md': '@AGENTS.md\n',
    'apps/web/package.json': '{"name":"web","scripts":{"build":"true"}}',
    'docs/commands.md': '`pnpm gone` `pnpm --filter web lint:docs` `pnpm --filter web build` `pnpm install`\n\n```sh\npnpm env:gone NAME pnpm lint:docs # pnpm comment\nnode --test scripts/gone.mjs\n```\n',
  });
  const { findings } = checkDocs(root);
  assert.ok(findings.every(({ level }) => level === 'warning'));
  assert.deepEqual(findings.map(({ file, line }) => `${file}:${line}`), [
    'AGENTS.md:1', 'apps/web/AGENTS.md:1', 'apps/web/AGENTS.md:1', 'docs/commands.md:4', 'docs/commands.md:5', 'docs/commands.md:1', 'docs/commands.md:1',
  ]);
  assert.deepEqual(findings.slice(3).map(({ message }) => message), [
    'pnpm script "env:gone" does not exist',
    'command refers to a missing file: scripts/gone.mjs',
    'pnpm script "gone" does not exist',
    'pnpm script "lint:docs" does not exist in web',
  ]);
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'log', () => {});
  assert.equal(main([], root), 0);
});

test('changed mode reports broken incoming links and leaves older failures to full mode', t => {
  const { root, put, commit } = fixture(t, { 'docs/old.md': '[x](already-missing.md)\n' });
  commit();
  const errors = [];
  t.mock.method(console, 'error', message => errors.push(message));
  t.mock.method(console, 'log', () => {});
  assert.equal(main(['--changed', '--base', 'HEAD'], root), 0);
  assert.equal(main([], root), 1);
  errors.length = 0;
  put('docs/guide.md', '# Guide\n');
  assert.equal(main(['--changed', '--base', 'HEAD'], root), 1);
  assert.deepEqual(errors, ['AGENTS.md:5: error: anchor does not exist: docs/guide.md#set-up--run']);
  errors.length = 0;
  put('docs/guide.md', null);
  put('scripts/run.mjs', null);
  assert.equal(main(['--changed', '--base', 'HEAD'], root), 1);
  assert.deepEqual(errors, [
    'AGENTS.md:5: error: link target does not exist: docs/guide.md#set-up--run',
    'AGENTS.md:5: error: link target does not exist: scripts/',
  ]);
  assert.throws(() => main(['--changed', '--base', 'absent'], root), /Cannot resolve Git merge base/);
});

test('changing the checker selects every finding', () => {
  const finding = { file: 'docs/old.md', related: [] };
  assert.deepEqual(affectedFindings([finding], ['scripts/dev/check-docs.mjs']), [finding]);
  assert.deepEqual(affectedFindings([finding], ['package.json']), []);
});

test('an empty repository fails and the command reports usage errors', t => {
  const { root } = fixture(t, Object.fromEntries(Object.keys(valid).map(path => [path, null])));
  assert.throws(() => checkDocs(root), /No Markdown files found/);
  const result = spawnSync(process.execPath, [join(repository, 'scripts/dev/check-docs.mjs'), '--unknown'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown option/);
});
