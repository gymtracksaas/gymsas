import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import test from 'node:test';
import { parseRelease, runProductionMigration, verifyReleaseRefs } from './manual-prod.mjs';
import { registeredMigrationVersions } from './verify-state.mjs';

const sha = 'a'.repeat(40);
const tag = 'prod-v1.0.0';
const versions = registeredMigrationVersions();
const boundary = versions.at(-1);
const args = ['--release', tag, '--sha', sha, '--from', 'empty', '--through', boundary];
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
