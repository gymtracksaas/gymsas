import assert from 'node:assert/strict';
import test from 'node:test';

import { describeRisks, formatReleaseBody, parseMergedPulls, placeBody, syncReleasePull } from './release-pr.mjs';

const sha = 'a'.repeat(40);
const manifest = JSON.stringify({ '20261219115146_old.sql': 'c'.repeat(64) });
const log = [
  'Merge pull request #12 from gymtracksaas/feat/1-new_screen\nShow a new screen for @owners',
  'Merge pull request #11 from gymtracksaas/fix/2-totals\nfix: correct totals\n\nMore text',
  'Merge pull request #10 from gymtracksaas/chore/3-tools\nFaster checks',
  'docs: a direct commit\n',
].join('\0');

async function sync({ open = null, create = 'false', status = 200, developSha = sha, files = 'apps/web/src/a.ts\n', responseUrl = `https://github.com/gymtracksaas/gymsas/pull/${open?.number ?? 1}` } = {}) {
  const lines = [];
  const writes = [];
  const run = (_command, args) => {
    if (args[0] === 'rev-parse') return `${sha}\n`;
    if (args[0] === 'diff') return files;
    if (args[0] === 'for-each-ref') return 'prod-v1.7.0\nprod-v1.6.0\n';
    if (args[0] === 'show') return manifest;
    return log;
  };
  const fetchImpl = async (url, { method, body, redirect }) => {
    assert.equal(new URL(url).origin, 'https://api.github.com');
    assert.equal(redirect, 'error');
    if (method === 'GET') return Response.json(url.endsWith('/commits/develop') ? { sha: developSha } : [open].filter(Boolean));
    writes.push({ method, path: new URL(url).pathname, body: JSON.parse(body) });
    return Response.json({ html_url: responseUrl }, { status });
  };
  await syncReleasePull({ env: { GH_TOKEN: 't', CREATE: create }, fetchImpl, run, log: (line) => lines.push(line) });
  return { writes, output: lines.join('\n') };
}

test('merged pull requests are grouped and nobody is notified by name', () => {
  const pulls = parseMergedPulls(log);
  assert.deepEqual(pulls.map(({ number }) => number), [12, 11, 10]);
  const body = formatReleaseBody({ tag: 'prod-v1.8.0', sha, pulls, files: ['README.md'], migrations: { from: '1', pending: [], risky: [], refused: [] } });
  assert.match(body, /### New\n\n- Show a new screen[^\n]*\(#12\)[\s\S]*### Fixed\n\n- fix: correct totals \(#11\)[\s\S]*### Internal\n\n- Faster checks \(#10\)/);
  assert.doesNotMatch(body, /@owners/);
  assert.match(body, /None found by the automatic check/);
});

test('risks come from the changed files and the migrations', () => {
  const none = { risky: [], refused: [] };
  assert.deepEqual(describeRisks(['apps/api/src/payments/a.spec.ts', 'apps/web/src/home.tsx'], none), []);
  assert.equal(describeRisks(['apps/api/src/payments/a.ts', 'apps/api/src/auth/b.ts', 'pnpm-lock.yaml', '.github/workflows/ci.yml'], none).length, 4);
  const found = describeRisks([], { risky: [{ name: 'a.sql' }, { name: 'a.sql' }], refused: [{ name: 'b.sql' }] });
  assert.match(found[0], /Blocks the release.*`b\.sql`/);
  assert.match(found[1], /`a\.sql`$/);
});

test('an update replaces only the generated part of the text', () => {
  const first = placeBody('Owner note', 'one');
  const second = placeBody(`${first}\nMore notes`, 'two');
  assert.doesNotMatch(second, /one/);
  assert.match(second, /two[\s\S]*Owner note\nMore notes$/);
});

test('a push updates an open release pull request and opens none', async () => {
  assert.deepEqual((await sync()).writes, []);
  const { writes: [write] } = await sync({ open: { number: 7, body: '' } });
  assert.deepEqual([write.method, write.path, write.body.title], ['PATCH', '/repos/gymtracksaas/gymsas/pulls/7', 'Release prod-v1.8.0']);
});

test('a passing daily run opens it from develop to main', async () => {
  const { writes: [write] } = await sync({ create: 'true' });
  assert.deepEqual([write.method, write.body.base, write.body.head], ['POST', 'main', 'develop']);
});

test('nothing is written when develop moved on or has nothing new', async () => {
  assert.deepEqual((await sync({ create: 'true', developSha: 'b'.repeat(40) })).writes, []);
  assert.deepEqual((await sync({ create: 'true', files: '' })).writes, []);
});

test('a repository that forbids it gets a link and a warning, another refusal fails', async () => {
  assert.match((await sync({ create: 'true', status: 403 })).output, /^::warning.*compare\/main\.\.\.develop/);
  await assert.rejects(sync({ create: 'true', status: 422 }), /HTTP 422/);
  await assert.rejects(sync({ open: { number: 7 }, status: 403 }), /HTTP 403/);
});

test('release sync rejects an invalid open pull number before writing', async () => {
  for (const number of [null, '7', 0, 7.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(sync({ open: { number } }), /invalid release pull request number/);
  }
});

test('release sync logs only a canonical URL for the intended pull request', async () => {
  const open = { number: 7, body: '' };
  assert.match((await sync({ open })).output, /https:\/\/github.com\/gymtracksaas\/gymsas\/pull\/7$/);
  for (const responseUrl of [
    'https://github.com/gymtracksaas/gymsas/pull/8',
    'https://github.com/another/gymsas/pull/7',
    'https://github.com/gymtracksaas/gymsas/pull/7\n::warning::unexpected',
  ]) {
    assert.equal((await sync({ open, responseUrl })).output, 'Updated Release prod-v1.8.0');
  }
});
