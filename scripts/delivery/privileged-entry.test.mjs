import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { rootManifestDigest, TRUSTED_ROOTS } from './helper-input-contract.mjs';
import { runPrivileged, capabilityKeys, entryConfigDigest } from './privileged-entry.mjs';
import { trustedPath } from '../ci/trusted-process.mjs';

const valid = () => JSON.parse(readFileSync(new URL('./fixtures/helper-input-contract/valid-helper-input.json', import.meta.url), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const printEnv = key => `process.stdout.write(process.env[${JSON.stringify(key)}] ?? 'absent')`;

function snapshot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gymtrack-priv-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const roots = Object.fromEntries(TRUSTED_ROOTS.map(k => [k, join(dir, k)])); Object.values(roots).forEach(path => mkdirSync(path));
  const files = Object.fromEntries(TRUSTED_ROOTS.map(k => [k, []]));
  function add(root, path, content) { writeFileSync(join(roots[root], path), content); files[root].push({ path, sha256: hash(content) }); }
  add('approvedExecutableRoot', 'helper.mjs', 'export const trusted = true;');
  add('approvedToolDependencyRoot', 'tool.mjs', 'export const tool = true;');
  add('candidateDataRoot', 'migration.sql', 'ALTER TABLE fixture ADD COLUMN optional text;');
  add('candidateDataRoot', 'catalog.json', '{"tables":["fixture"]}');
  const rootsHashes = () => Object.fromEntries(TRUSTED_ROOTS.map(k => [k, rootManifestDigest(files[k])]));
  const input = valid();
  input.roots = roots;
  input.rootsHashes = rootsHashes();
  input.policy.rootsHashes = rootsHashes();
  input.privilegedInventory = {
    privilegedImports: [{ root: 'approvedExecutableRoot', ...files.approvedExecutableRoot[0] }],
    subprocesses: [], dataReads: [{ root: 'candidateDataRoot', ...files.candidateDataRoot[0] }],
    noRuntimeRewiring: true,
  };
  return { dir, roots, files, rootsHashes, input };
}

test('verified snapshot executes node with sanitized environment and no inherited secrets', t => {
  const s = snapshot(t);
  const out = String(runPrivileged({
    input: s.input, files: s.files, program: 'node',
    args: ['--input-type=module', '-e', `${printEnv('NODE_OPTIONS')};process.stdout.write('|');${printEnv('PATH')};process.stdout.write('|');${printEnv('SOPS_AGE_KEY')}`],
    env: { NODE_OPTIONS: undefined }, encoding: 'utf8', cwd: s.roots.privateOutputRoot,
  }));
  assert.ok(out.startsWith(`absent|${trustedPath}|absent`));
});

test('unmanifested candidate bytes change the root digest and deny before any subprocess runs', t => {
  const s = snapshot(t);
  const sentinel = join(s.dir, 'executed.txt');
  const evil = 'candidate-planted executable bytes';
  // Candidate plants extra bytes in its data root. The manifest is updated
  // to match the bytes on disk, but the approved root digest in policy now
  // disagrees, so the snapshot check must deny before any subprocess runs.
  // (This proves manifest/digest enforcement; it does not by itself prove
  // node module-resolution isolation — see the cwd test below.)
  writeFileSync(join(s.roots.candidateDataRoot, 'node_modules-evil.mjs'), evil);
  s.files.candidateDataRoot.push({ path: 'node_modules-evil.mjs', sha256: hash(evil) });
  // A valid private cwd is supplied so the denial cannot come from the cwd
  // check: only snapshot/digest enforcement can reject this call.
  assert.throws(() => runPrivileged({
    input: s.input, files: s.files, program: 'node',
    args: ['--input-type=module', '-e', `import { writeFileSync } from 'node:fs'; writeFileSync('${sentinel}', 'executed')`],
    encoding: 'utf8', cwd: s.roots.privateOutputRoot,
  }), /HELPER_INPUT_DENIED/);
  assert.equal(existsSync(sentinel), false, 'subprocess must not run when snapshot fails');
});

test('credential canary is not inherited and credential capabilities are disabled', t => {
  const s = snapshot(t);
  const canary = join(s.dir, 'canary-secret.txt');
  writeFileSync(canary, 'credential-free adversarial canary');
  // A candidate that ran first cannot widen the snapshot to admit an
  // out-of-roots path as a privileged import.
  const evilInput = structuredClone(s.input);
  evilInput.privilegedInventory.privilegedImports.push({ root: 'candidateDataRoot', path: '../canary-secret.txt', sha256: hash('credential-free adversarial canary') });
  assert.throws(() => runPrivileged({ input: evilInput, files: s.files, program: 'node', args: ['--version'], encoding: 'utf8', cwd: s.roots.privateOutputRoot }), /HELPER_INPUT_DENIED/);
  // The canary lives in the real parent env: the default child must see it
  // as absent; credential-bearing capabilities must be rejected.
  const saved = process.env.MIGRATION_DATABASE_URL;
  process.env.MIGRATION_DATABASE_URL = 'postgres://canary-db';
  t.after(() => { if (saved === undefined) delete process.env.MIGRATION_DATABASE_URL; else process.env.MIGRATION_DATABASE_URL = saved; });
  const run = capability => String(runPrivileged({
    input: s.input, files: s.files, program: 'node', capability,
    args: ['--input-type=module', '-e', printEnv('MIGRATION_DATABASE_URL')],
    encoding: 'utf8', cwd: s.roots.privateOutputRoot,
  }));
  assert.equal(run('default'), 'absent');
  for (const capability of ['sql', 'sops', 'hosting', 'git-remote']) {
    assert.throws(() => run(capability), /PRIVILEGED_ENTRY_DENIED: Capability disabled/);
  }
  rmSync(canary);
});

test('cwd is confined to the private output root; candidate roots and escapes are denied', t => {
  const s = snapshot(t);
  const run = cwd => () => runPrivileged({
    input: s.input, files: s.files, program: 'node',
    args: ['--input-type=module', '-e', printEnv('PATH')], encoding: 'utf8', cwd,
  });
  assert.throws(run(undefined), /PRIVILEGED_ENTRY_DENIED: cwd must be an absolute path/);
  assert.throws(run(s.roots.candidateDataRoot), /PRIVILEGED_ENTRY_DENIED: cwd must be inside/);
  assert.throws(run(s.roots.approvedExecutableRoot), /PRIVILEGED_ENTRY_DENIED: cwd must be inside/);
  assert.throws(run('/tmp'), /PRIVILEGED_ENTRY_DENIED: cwd must be inside/);
  assert.throws(run(`${s.roots.privateOutputRoot}/../candidateDataRoot`), /PRIVILEGED_ENTRY_DENIED: cwd must be inside/);
  assert.equal(String(run(s.roots.privateOutputRoot)()), trustedPath);
});

test('loader env, relative cwd and unknown capability fail closed with stable codes', t => {
  const s = snapshot(t);
  assert.throws(() => runPrivileged({ input: s.input, files: s.files, program: 'node', args: ['--version'], cwd: s.roots.privateOutputRoot, env: { LD_PRELOAD: '/evil.so' } }), /PRIVILEGED_ENTRY_DENIED/);
  assert.throws(() => runPrivileged({ input: s.input, files: s.files, program: 'node', args: ['--version'], cwd: 'relative/path' }), /PRIVILEGED_ENTRY_DENIED/);
  assert.throws(() => runPrivileged({ input: s.input, files: s.files, program: 'node', args: ['--version'], cwd: s.roots.privateOutputRoot, capability: 'everything' }), /PRIVILEGED_ENTRY_DENIED/);
});

test('entry config digest is stable, 64 hex, and capability keys never include loader or secret unions', () => {
  assert.match(entryConfigDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(capabilityKeys('default'), ['LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR']);
  for (const key of capabilityKeys('sops')) assert.ok(key !== 'VERCEL_TOKEN' && key !== 'MIGRATION_DATABASE_URL');
  for (const key of capabilityKeys('hosting')) assert.ok(key !== 'SOPS_AGE_KEY');
});
