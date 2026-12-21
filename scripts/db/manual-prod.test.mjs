import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import test from 'node:test';
import {
  detectDestructiveSql,
  formatProductionPlan,
  main,
  parseCiApplyRelease,
  parsePlanRelease,
  parseRelease,
  runCiProductionMigration,
  runProductionMigration,
  runProductionPlan,
  verifyReleaseRefs,
  verifyReleaseRefsApi,
} from './manual-prod.mjs';
import { registeredMigrationVersions } from './verify-state.mjs';

const sha = 'a'.repeat(40);
const tag = 'prod-v1.0.0';
const versions = registeredMigrationVersions();
const boundary = versions.at(-1);
const args = ['--release', tag, '--sha', sha, '--from', 'empty', '--through', boundary];
const planArgs = ['--plan', '--release', tag, '--sha', sha, '--through', boundary];
const planArgsWithoutBoundary = ['--plan', '--release', tag, '--sha', sha];
const migrationUrl = 'postgresql://postgres@localhost/postgres';
const manifest = JSON.parse(readFileSync(new URL('../../supabase/migrations/manifest.json', import.meta.url), 'utf8'));
const tagRef = `refs/tags/${tag}`;
const mainRef = 'refs/heads/main';

test('requires exact release identity and a registered, ordered migration range', () => {
  assert.deepEqual(parseRelease(args), { tag, sha, from: 'empty', throughVersion: boundary });
  for (const [index, value] of [[1, 'develop'], [1, 'prod-v1..0'], [3, 'aaaaaa'], [5, '1'], [7, '99991001000000']]) {
    const invalid = [...args];
    invalid[index] = value;
    assert.throws(() => parseRelease(invalid));
  }
  assert.throws(() => parseRelease([...args.slice(0, 5), boundary, '--through', versions[0]]));
});

test('checks the live main and both lightweight and annotated release tags', () => {
  const release = parseRelease(args);
  const main = `${sha}\t${mainRef}\n`;
  const tagLine = `${sha}\t${tagRef}\n`;
  const annotated = `${'b'.repeat(40)}\t${tagRef}\n${sha}\t${tagRef}^{}\n`;
  assert.doesNotThrow(() => verifyReleaseRefs(release, (_program, gitArgs) => {
    assert.deepEqual(gitArgs, ['ls-remote', 'git@gitlab.com:trackgym101/gymsas.git', mainRef, tagRef, `${tagRef}^{}`]);
    return main + tagLine;
  }));
  assert.doesNotThrow(() => verifyReleaseRefs(release, () => main + annotated));
  for (const output of [main, tagLine, main.replace(sha, 'c'.repeat(40)) + annotated]) {
    assert.throws(() => verifyReleaseRefs(release, () => output), /must match both/);
  }
});

test('refuses automation and refuses the unverified production target before confirmation', async () => {
  const confirm = () => assert.fail('must stop before requesting confirmation');
  await assert.rejects(runProductionMigration(args, { interactive: false, env: {}, confirm }), /interactive operator/);
  await assert.rejects(runProductionMigration(args, { interactive: true, env: { CIRCLECI: 'true' }, confirm }),
    /outside CI/);
  const verifyTarget = () => { throw new Error('unverified target'); };
  await assert.rejects(runProductionMigration(args, { interactive: true, env: {}, confirm, verifyTarget }), /unverified/);
});

test('requires confirmation and live refs before handing the exact release to the executor', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-ca-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const caFile = join(directory, 'root.pem');
  writeFileSync(caFile, rootCertificates[0]);
  const events = [];
  const contract = { verified: true };
  const setup = {
    interactive: true,
    env: { MIGRATION_DATABASE_URL: 'postgresql://postgres@localhost/postgres', MIGRATION_CA_FILE: caFile },
    creatorContract: contract,
    verifyTarget: (target, { targetEnv }) => {
      assert.equal(target, 'prod');
      assert.equal(targetEnv, 'prod');
      return 'verified-prod';
    },
    readCandidate: () => ({ sha, porcelain: '' }),
    verifyRefs: () => events.push('refs'),
    execute: (options) => {
      events.push('execute');
      assert.equal(options.creatorContract, contract);
      assert.equal(options.environment, 'prod');
      assert.equal(options.throughVersion, boundary);
      assert.deepEqual(options.release, { ...parseRelease(args), projectRef: 'verified-prod' });
    },
  };
  await assert.rejects(runProductionMigration(args, { ...setup, creatorContract: { verified: false } }), /contract is unverified/);
  await assert.rejects(runProductionMigration(args, { ...setup, readCandidate: () => ({ sha: 'b'.repeat(40), porcelain: '' }) }),
    /exact approved release SHA/);
  await assert.rejects(runProductionMigration(args, {
    ...setup,
    env: {},
    confirm: () => assert.fail('must stop before requesting confirmation'),
  }), /MIGRATION_CA_FILE/);
  await assert.rejects(runProductionMigration(args, { ...setup, confirm: () => false }), /Confirmation did not match/);
  assert.deepEqual(events, []);
  const receipt = await runProductionMigration(args, { ...setup, confirm: () => true });
  assert.deepEqual(events, ['refs', 'execute']);
  assert.match(receipt, /^\.cache\/migration-prod-prod-v1\.0\.0-\d{14}-[a-f0-9-]+\.json$/);
});

function planCaFile(t) {
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-plan-ca-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const caFile = join(directory, 'root.pem');
  writeFileSync(caFile, rootCertificates[0]);
  return caFile;
}

function mockPlanSql(history, events) {
  const ledgerPresent = Array.isArray(history);
  const sql = (strings) => {
    const text = strings.join('');
    if (text.includes('to_regclass')) {
      events.push('regclass');
      return [{ present: ledgerPresent }];
    }
    if (text.includes('FROM supabase_migrations.schema_migrations')) {
      events.push('history');
      return (history ?? []).map((version) => ({ version }));
    }
    throw new Error(`unexpected ledger query: ${text}`);
  };
  sql.unsafe = async (statement) => {
    events.push({
      'BEGIN TRANSACTION READ ONLY': 'begin',
      COMMIT: 'commit',
      ROLLBACK: 'rollback',
    }[statement] ?? `unsafe:${statement}`);
    return [];
  };
  sql.end = async () => { events.push('end'); };
  return sql;
}

function planDeps(caFile, history, events = [], overrides = {}) {
  return {
    env: { MIGRATION_DATABASE_URL: migrationUrl, MIGRATION_CA_FILE: caFile },
    creatorContract: { verified: true },
    verifyTarget: (target, { targetEnv }) => {
      assert.equal(target, 'prod');
      assert.equal(targetEnv, 'prod');
      return 'verified-prod';
    },
    readCandidate: () => ({ sha, porcelain: '' }),
    verifyRefs: () => events.push('refs'),
    openSql: ({ url, ca, hostname }) => {
      assert.equal(url, migrationUrl);
      assert.equal(ca, rootCertificates[0]);
      assert.equal(hostname, 'localhost');
      return mockPlanSql(history, events);
    },
    ...overrides,
  };
}

test('plan arguments require a release tag, a full SHA and an optional registered boundary', () => {
  assert.deepEqual(parsePlanRelease(planArgs), { tag, sha, throughVersion: boundary });
  assert.deepEqual(parsePlanRelease(planArgsWithoutBoundary), { tag, sha, throughVersion: boundary });
  for (const invalid of [
    args,
    ['--apply', '--release', tag, '--sha', sha],
    ['--plan', 'release', tag, '--sha', sha],
    ['--plan', '--release', 'develop', '--sha', sha],
    ['--plan', '--release', 'prod-v1..0', '--sha', sha],
    ['--plan', '--release', tag, 'sha', sha],
    ['--plan', '--release', tag, '--sha', 'aaaaaa'],
    ['--plan', '--release', tag, '--sha', sha, '--from', 'empty'],
    ['--plan', '--release', tag, '--sha', sha, '--through', '99991001000000'],
    ['--plan', '--release', tag, '--sha', sha, '--through', boundary, 'extra'],
  ]) {
    assert.throws(() => parsePlanRelease(invalid));
  }
});

test('plan reports every registered migration when the live PROD ledger is unbootstrapped', async (t) => {
  const events = [];
  const summary = await runProductionPlan(planArgs, planDeps(planCaFile(t), null, events));
  assert.equal(summary.projectRef, 'verified-prod');
  assert.equal(summary.liveHead, 'empty');
  assert.equal(summary.boundary, boundary);
  assert.deepEqual(summary.plan.pending.map((entry) => entry.name), Object.keys(manifest).sort());
  assert.deepEqual(events, ['refs', 'begin', 'regclass', 'commit', 'end']);
  const output = formatProductionPlan(summary);
  assert.match(output, /Verified PROD project: verified-prod/);
  assert.match(output, new RegExp(`Release: ${tag} \\(${sha}\\)`));
  assert.match(output, /Live PROD head: empty/);
  assert.match(output, new RegExp(`${versions.length} pending migrations:`));
  assert.match(output, new RegExp(`1\\. ${versions[0]}_[^ ]+\\.sql \\(${manifest[Object.keys(manifest).sort()[0]]}\\)`));
  assert.match(output, new RegExp(`pnpm db:apply:prod --release ${tag} --sha ${sha} --from empty --through ${boundary}`));
});

test('plan lists exactly the pending migrations when live PROD is behind by N', async (t) => {
  const events = [];
  const applied = versions.slice(0, 3);
  const summary = await runProductionPlan(planArgs, planDeps(planCaFile(t), applied, events));
  assert.equal(summary.liveHead, applied.at(-1));
  assert.equal(summary.plan.pending.length, versions.length - applied.length);
  assert.deepEqual(summary.plan.pending.map((entry) => entry.name), Object.keys(manifest).sort().slice(3));
  for (const entry of summary.plan.pending) {
    assert.equal(entry.checksum, manifest[entry.name]);
  }
  assert.deepEqual(events, ['refs', 'begin', 'regclass', 'history', 'commit', 'end']);
  const output = formatProductionPlan(summary);
  assert.match(output, new RegExp(`Live PROD head: ${applied.at(-1)}`));
  assert.match(output, new RegExp(`${versions.length - applied.length} pending migrations:`));
  assert.match(output, new RegExp(`--from ${applied.at(-1)} --through ${boundary}`));
});

test('plan reports zero pending migrations when live PROD is already at the boundary', async (t) => {
  const events = [];
  const summary = await runProductionPlan(planArgsWithoutBoundary, planDeps(planCaFile(t), versions, events));
  assert.equal(summary.liveHead, boundary);
  assert.equal(summary.boundary, boundary);
  assert.deepEqual(summary.plan.pending, []);
  const output = formatProductionPlan(summary);
  assert.match(output, /0 pending migrations/);
  assert.match(output, new RegExp(`pnpm db:apply:prod --release ${tag} --sha ${sha} --from ${boundary} --through ${boundary}`));
  assert.doesNotMatch(output, /\.sql \(/);
});

test('plan mode never executes an apply, asks for confirmation or writes a receipt', async (t) => {
  const events = [];
  const execute = () => assert.fail('plan mode must not execute the apply');
  const confirm = () => assert.fail('plan mode must not request confirmation');
  const result = await main(planArgs, planDeps(planCaFile(t), [], events, { execute, confirm }));
  assert.equal(result.mode, 'plan');
  assert.equal(result.receipt, undefined);
  assert.equal('receipt' in result.summary, false);
  assert.deepEqual(events, ['refs', 'begin', 'regclass', 'history', 'commit', 'end']);
  assert.doesNotMatch(formatProductionPlan(result.summary), /^Receipt /m);
});

test('plan fails closed on CI, target, contract, checkout SHA, TLS CA, refs and history', async (t) => {
  const caFile = planCaFile(t);
  const setup = planDeps(caFile, []);
  await assert.rejects(runProductionPlan(planArgs, { ...setup, env: { ...setup.env, CI: 'true' } }), /CI/);
  await assert.rejects(runProductionPlan(planArgs, {
    ...setup, verifyTarget: () => { throw new Error('unverified target'); },
  }), /unverified target/);
  await assert.rejects(runProductionPlan(planArgs, { ...setup, creatorContract: { verified: false } }), /contract is unverified/);
  await assert.rejects(runProductionPlan(planArgs, {
    ...setup, readCandidate: () => ({ sha: 'b'.repeat(40), porcelain: '' }),
  }), /exact approved release SHA/);
  await assert.rejects(runProductionPlan(planArgs, {
    ...setup, env: { MIGRATION_DATABASE_URL: migrationUrl },
  }), /MIGRATION_CA_FILE/);
  await assert.rejects(runProductionPlan(planArgs, {
    ...setup, verifyRefs: () => { throw new Error('refs mismatch'); },
  }), /refs mismatch/);
  const events = [];
  await assert.rejects(
    runProductionPlan(planArgs, planDeps(caFile, [versions[1]], events)),
    /not a prefix/,
  );
  assert.deepEqual(events, ['refs', 'begin', 'regclass', 'history', 'commit', 'end']);
});

test('ci-apply argument parsing validates tag, sha, optional boundary, and json flag', () => {
  assert.deepEqual(parseCiApplyRelease(['--ci-apply', '--release', tag, '--sha', sha]), {
    tag, sha, throughVersion: boundary, json: false,
  });
  assert.deepEqual(parseCiApplyRelease(['--ci-apply', '--release', tag, '--sha', sha, '--through', boundary, '--json']), {
    tag, sha, throughVersion: boundary, json: true,
  });
  for (const invalid of [
    ['--plan', '--release', tag, '--sha', sha],
    ['--ci-apply', '--release', 'develop', '--sha', sha],
    ['--ci-apply', '--release', tag, '--sha', '1234'],
    ['--ci-apply', '--release', tag, '--sha', sha, '--through', '99991001000000'],
  ]) {
    assert.throws(() => parseCiApplyRelease(invalid));
  }
});

test('destructive SQL detector flags DROP, TRUNCATE, and ALTER COLUMN TYPE while ignoring comments', () => {
  const safe = detectDestructiveSql([{ name: 'a.sql' }], () => '-- DROP TABLE app.customers;\n/* TRUNCATE app.customers; */\nALTER POLICY p ON app.customers USING (true);');
  assert.deepEqual(safe, []);
  const dropped = detectDestructiveSql([{ name: 'b.sql' }], () => 'DROP TABLE app.customers;');
  assert.equal(dropped.length, 1);
  const truncated = detectDestructiveSql([{ name: 'c.sql' }], () => 'TRUNCATE app.customers;');
  assert.equal(truncated.length, 1);
  const altered = detectDestructiveSql([{ name: 'd.sql' }], () => 'ALTER TABLE app.customers ALTER COLUMN phone TYPE varchar(20);');
  assert.equal(altered.length, 1);
});

test('ci-apply refuses unauthorized environments, skips when up to date, blocks destructive SQL, and verifies post-apply head', async (t) => {
  const caFile = planCaFile(t);
  const ciArgs = ['--ci-apply', '--release', tag, '--sha', sha, '--json'];
  const ciEnv = {
    CIRCLECI: 'true',
    CIRCLE_BRANCH: 'main',
    GYMTRACK_PROD_CI_APPLY: '1',
    MIGRATION_DATABASE_URL: migrationUrl,
    MIGRATION_CA_FILE: caFile,
  };

  for (const badEnv of [
    { ...ciEnv, CIRCLECI: 'false' },
    { ...ciEnv, CIRCLE_BRANCH: 'develop' },
    { ...ciEnv, GYMTRACK_PROD_CI_APPLY: '0' },
  ]) {
    await assert.rejects(
      runCiProductionMigration(ciArgs, planDeps(caFile, [], [], { env: badEnv })),
      /authorized CircleCI main/,
    );
  }

  const github = {
    ...ciEnv, CIRCLECI: undefined, GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'gymtracksaas/gymsas',
    GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push', GITHUB_JOB: 'production', GITHUB_SHA: sha, GH_TOKEN: 'fixture',
  };
  for (const override of [{ GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REF: 'refs/heads/develop' },
    { GITHUB_REPOSITORY: 'fork/gymsas' }, { GH_TOKEN: '' }, { GITHUB_SHA: 'bad' }]) {
    await assert.rejects(runCiProductionMigration(ciArgs, planDeps(caFile, [], [], {
      env: { ...github, ...override },
    })), /authorized|differs from GitHub/);
  }
  const githubDeps = planDeps(caFile, versions, [], {
    env: github, verifyRefs: undefined,
    fetchImpl: async () => ({ ok: true, json: async () => ({ object: { type: 'commit', sha } }) }),
  });
  assert.equal((await runCiProductionMigration(ciArgs, githubDeps)).skipped, true);
  await assert.rejects(runCiProductionMigration(ciArgs, {
    ...githubDeps, fetchImpl: async () => ({ ok: true, json: async () => ({ object: { type: 'commit', sha: 'bad' } }) }),
  }), /lightweight release tag/);

  const skipped = await runCiProductionMigration(ciArgs, planDeps(caFile, versions, [], {
    env: ciEnv,
    execute: () => assert.fail('must not execute when zero pending'),
  }));
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.from, boundary);
  assert.equal(skipped.throughVersion, boundary);
  assert.deepEqual(skipped.pending, []);

  await assert.rejects(
    runCiProductionMigration(ciArgs, planDeps(caFile, versions.slice(0, -1), [], {
      env: ciEnv,
      readSql: () => 'DROP TABLE app.customers;',
      execute: () => assert.fail('must block destructive SQL before execute'),
    })),
    /destructive or locking SQL/,
  );

  let openCalls = 0;
  const events = [];
  const applied = await main(ciArgs, {
    ...planDeps(caFile, [], events, { env: ciEnv }),
    readSql: () => 'ALTER POLICY p ON app.customers USING (true);',
    openSql: () => {
      openCalls += 1;
      return mockPlanSql(openCalls === 1 ? versions.slice(0, -1) : versions, events);
    },
    execute: (options) => {
      events.push('execute');
      assert.equal(options.release.from, versions.at(-2));
      assert.equal(options.release.throughVersion, boundary);
    },
  });
  assert.equal(applied.mode, 'ci-apply');
  assert.equal(applied.summary.skipped, false);
  assert.equal(applied.summary.from, versions.at(-2));
  assert.equal(applied.summary.throughVersion, boundary);
  assert.equal(applied.summary.pending.length, 1);
  assert.match(applied.summary.receipt, /^\.cache\/migration-prod-prod-v1\.0\.0-/);
  assert.ok(events.includes('execute'));
});

test('verifyReleaseRefsApi validates matching main head and tag via GitLab HTTPS API', async () => {
  const okFetch = async (url) => {
    if (url.endsWith('/branches/main')) return Response.json({ commit: { id: sha } });
    if (url.endsWith(`/tags/${tag}`)) return Response.json({ commit: { id: sha } });
    throw new Error(`unexpected ${url}`);
  };
  await assert.doesNotReject(() => verifyReleaseRefsApi({ tag, sha, token: 'tok', fetchImpl: okFetch }));

  const mismatchFetch = async (url) => {
    if (url.endsWith('/branches/main')) return Response.json({ commit: { id: 'b'.repeat(40) } });
    return Response.json({ commit: { id: sha } });
  };
  await assert.rejects(() => verifyReleaseRefsApi({ tag, sha, token: 'tok', fetchImpl: mismatchFetch }), /must match both/);

  const errorFetch = async () => new Response('', { status: 401 });
  await assert.rejects(() => verifyReleaseRefsApi({ tag, sha, token: 'tok', fetchImpl: errorFetch }), /Could not verify/);
});
