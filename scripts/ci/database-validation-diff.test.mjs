import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertFeatureDatabaseReceipt } from './circleci-inspect.mjs';

const classifier = fileURLToPath(new URL('./database-validation-diff.sh', import.meta.url));
const docs = 'docs/UI-UX.md';
const styles = 'apps/web/src/app/page.module.css';

function fixture(t, origin = 'git@gitlab.com:trackgym101/gymsas.git') {
  const cwd = mkdtempSync(join(tmpdir(), 'gymtrack-db-classifier-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const write = (path, content = 'new') => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '--quiet', '-m', 'fixture change');
    return git('rev-parse', 'HEAD');
  };
  const bin = join(cwd, '.git', 'test-bin');
  mkdirSync(bin, { recursive: true });
  const systemGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/usr/bin/env bash
if [[ "$1" == fetch ]]; then
  exec "${systemGit}" fetch . "$4"
fi
exec "${systemGit}" "$@"
`, { mode: 0o700 });
  git('init', '--initial-branch=develop');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'origin', origin);
  write(docs, 'base');
  write('docs/other.md', 'base');
  write(styles, 'base');
  write('supabase/schema.sql', 'base');
  const base = commit();
  git('checkout', '-qb', 'feature');
  const classify = sha => execFileSync('bash', [classifier, sha], {
    cwd, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  return { cwd, base, git, write, commit, classify };
}

for (const [name, edits, verdict, reason] of [
  ['documentation', f => f.write(docs), 'skipped', 'eligible-diff'],
  ['landing page CSS', f => f.write(styles), 'skipped', 'eligible-diff'],
  ['eligible deletion', f => f.git('rm', docs), 'skipped', 'eligible-diff'],
  ['SQL deletion', f => f.git('rm', 'supabase/schema.sql'), 'ran', 'ineligible-diff'],
  ['rename from SQL', f => { f.git('rm', docs); f.git('mv', 'supabase/schema.sql', docs); }, 'ran', 'ineligible-diff'],
  ['rename to unknown path', f => f.git('mv', docs, 'mystery'), 'ran', 'ineligible-diff'],
  ['mixed server and CSS', f => { f.write(styles); f.write('apps/api/src/server.ts'); }, 'ran', 'ineligible-diff'],
  ['earlier server commit', f => { f.write('apps/api/src/server.ts'); f.commit(); f.write(docs); }, 'ran', 'ineligible-diff'],
  ['unknown path', f => f.write('docs/unknown.md'), 'ran', 'ineligible-diff'],
  ['classifier change', f => f.write('scripts/ci/database-validation-diff.sh'), 'ran', 'ineligible-diff'],
  ['CI wiring change', f => f.write('.circleci/config.yml'), 'ran', 'ineligible-diff'],
  ['executable presentation path', f => chmodSync(join(f.cwd, styles), 0o755), 'ran', 'ineligible-diff'],
]) {
  test(name, t => {
    const f = fixture(t);
    edits(f);
    const head = f.commit();
    assert.equal(f.classify(head), `${verdict} ${head} ${f.base} ${reason}`);
  });
}

test('Git settings cannot hide a changed submodule alongside eligible docs', t => {
  const f = fixture(t);
  f.git('config', 'diff.ignoreSubmodules', 'all');
  f.write(docs);
  f.git('add', docs);
  f.git('update-index', '--add', '--cacheinfo', `160000,${f.base},unknown-submodule`);
  f.git('commit', '-qm', 'docs and gitlink');
  const head = f.git('rev-parse', 'HEAD');
  assert.equal(f.classify(head), `ran ${head} ${f.base} ineligible-diff`);
});

test('a previously fetched develop cannot authorize a skip when the live fetch fails', t => {
  const f = fixture(t);
  f.write(docs);
  const head = f.commit();
  assert.equal(f.classify(head), `skipped ${head} ${f.base} eligible-diff`);
  f.git('branch', '-D', 'develop');
  assert.equal(f.classify(head), `ran ${head} - unverifiable-base`);
});

test('an origin outside the project cannot authorize a skip', t => {
  const f = fixture(t, 'https://gitlab.com/other/project.git');
  f.write(docs);
  const head = f.commit();
  assert.equal(f.classify(head), `ran ${head} - untrusted-origin`);
});

test('merge evidence requires a fresh trusted verdict and the exact job outcome', () => {
  const sha = 'a'.repeat(40);
  const base = 'b'.repeat(40);
  const receipt = `skipped ${sha} ${base} eligible-diff`;
  const evidence = { receipt, sha, ran: false, expectedSkip: receipt };
  assert.equal(assertFeatureDatabaseReceipt(evidence), 'skipped — eligible diff');
  for (const fields of [
    { receipt: '' },
    { sha: 'c'.repeat(40) },
    { expectedSkip: `skipped ${sha} ${'d'.repeat(40)} eligible-diff` },
    { expectedSkip: undefined },
    { ran: true },
    { receipt: `ran ${sha} - unverifiable-base` },
  ]) {
    assert.throws(() => assertFeatureDatabaseReceipt({ ...evidence, ...fields }), /database receipt/i);
  }
  assert.equal(assertFeatureDatabaseReceipt({
    ...evidence, receipt: `ran ${sha} ${base} ineligible-diff`, ran: true,
  }), 'ran');
});
