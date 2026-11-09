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
    env: { NODE_OPTIONS: undefined }, encoding: 'utf8',
  }));
  assert.ok(out.startsWith(`absent|${trustedPath}|absent`));
});

test('tampered candidate node_modules or helper bytes deny before any subprocess runs', t => {
  const s = snapshot(t);
  const sentinel = join(s.roots.privateOutputRoot, 'executed.txt');
  const evil = "require('fs').writeFileSync(process.argv[1], 'executed')";
  // Candidate tries to plant executable bytes in its data root.
  writeFileSync(join(s.roots.candidateDataRoot, 'node_modules-evil.mjs'), evil);
  s.files.candidateDataRoot.push({ path: 'node_modules-evil.mjs', sha256: hash(evil) });
  assert.throws(() => runPrivileged({
    input: s.input, files: s.files, program: 'node',
    args: ['--input-type=module', '-e', `require('fs').writeFileSync('${sentinel}', 'executed')`],
    encoding: 'utf8',
  }));
  assert.equal(existsSync(sentinel), false, 'subprocess must not run when snapshot fails');
  rmSync(join(s.roots.candidateDataRoot, 'node_modules-evil.mjs')) ;
});

test('credential canary placed outside roots is unreadable through the entry env', t => {
  const s = snapshot(t);
  const canary = join(s.dir, 'canary-secret.txt');
  writeFileSync(canary, 'credential-free adversarial canary');
  // A candidate that ran first (e.g. a package hook) left a surviving process
  // and files behind, but the privileged child sees no credential key and
  // cannot widen the snapshot to admit the canary as privileged input.
  const evilInput = structuredClone(s.input);
  evilInput.privilegedInventory.privilegedImports.push({ root: 'candidateDataRoot', path: '../canary-secret.txt', sha256: hash('credential-free adversarial canary') });
  assert.throws(() => runPrivileged({ input: evilInput, files: s.files, program: 'node', args: ['--version'], encoding: 'utf8' }));
  const out = String(runPrivileged({
    input: s.input, files: s.files, program: 'node',
    args: ['--input-type=module', '-e', printEnv('MIGRATION_DATABASE_URL')],
    encoding: 'utf8',
  }));
  assert.equal(out, 'absent');
  rmSync(canary);
});

test('loader env, relative cwd and unknown capability fail closed with stable codes', t => {
  const s = snapshot(t);
  assert.throws(() => runPrivileged({ input: s.input, files: s.files, program: 'node', args: ['--version'], env: { LD_PRELOAD: '/evil.so' } }), /PRIVILEGED_ENTRY_DENIED/);
  assert.throws(() => runPrivileged({ input: s.input, files: s.files, program: 'node', args: ['--version'], cwd: 'relative/path' }), /PRIVILEGED_ENTRY_DENIED/);
  assert.throws(() => runPrivileged({ input: s.input, files: s.files, program: 'node', args: ['--version'], capability: 'everything' }), /TRUSTED_PROCESS_DENIED/);
});

test('entry config digest is stable, 64 hex, and capability keys never include loader or secret unions', () => {
  assert.match(entryConfigDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(capabilityKeys('default'), ['HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR']);
  for (const key of capabilityKeys('sops')) assert.ok(key !== 'VERCEL_TOKEN' && key !== 'MIGRATION_DATABASE_URL');
  for (const key of capabilityKeys('hosting')) assert.ok(key !== 'SOPS_AGE_KEY');
});
