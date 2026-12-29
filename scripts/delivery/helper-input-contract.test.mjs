import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { validateHelperInput, verifyHelperSnapshot, verifyRootsOffline, rootManifestDigest, TRUSTED_ROOTS } from './helper-input-contract.mjs';
const valid = () => JSON.parse(readFileSync(new URL('./fixtures/helper-input-contract/valid-helper-input.json', import.meta.url), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
test('explicit identities, policy HEAD distinct from app candidate; immutable result', () => {
  const input = valid(); const output = validateHelperInput(input);
  assert.notEqual(output.invocation.appSha, output.invocation.policySha); assert.ok(Object.isFrozen(output.policy.identities));
  assert.deepEqual(input, valid());
});
test('reject missing/unknown fields, ambiguous identity and owner/hold mismatch', () => {
  for (const mutate of [i => i.extra = true, i => delete i.candidate.configSha, i => i.attempt.ownerId = '101', i => i.hold.ownerId = 102, i => i.hold.attemptId = 'other', i => i.candidate.appSha = 'f'.repeat(40), i => i.candidate.policySha = 'f'.repeat(40), i => i.candidate.hooks = ['evil']]) {
    const i = valid(); mutate(i); assert.throws(() => validateHelperInput(i));
  }
});
test('candidate cannot redirect targets or approved roots, or supply stale observations', () => {
  for (const mutate of [i => i.target.targetId = 'prod', i => i.target.environment = 'prod', i => i.candidate.targetContractDigest = 'f'.repeat(64), i => i.rootsHashes.approvedExecutableRoot = 'f'.repeat(64), i => i.target.observedAtUtc = '2026-11-09T08:00:00Z', i => i.target.observedAtUtc = '2026-11-09T11:00:00Z']) {
    const i = valid(); mutate(i); assert.throws(() => validateHelperInput(i));
  }
});
test('deny relative, aliased, traversal and overlapping roots and executable candidate inventory', () => {
  for (const path of ['relative/path', '/a/../b', '/a/./b', '/a//b', '/a/', '/', '/a\\b']) { const i = valid(); i.roots.candidateDataRoot = path; assert.throws(() => validateHelperInput(i)); }
  const i = valid(); i.roots.candidateDataRoot = `${i.roots.approvedExecutableRoot}/sub`; assert.throws(() => validateHelperInput(i), /OVERLAP/);
  const j = valid(); j.privilegedInventory.privilegedImports[0].root = 'candidateDataRoot'; assert.throws(() => validateHelperInput(j), /Candidate code/);
});
function snapshot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gymtrack-contract-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const roots = Object.fromEntries(TRUSTED_ROOTS.map(k => [k, join(dir, k)])); Object.values(roots).forEach(path => mkdirSync(path));
  const files = Object.fromEntries(TRUSTED_ROOTS.map(k => [k, []]));
  function add(root, path, content) { writeFileSync(join(roots[root], path), content); files[root].push({ path, sha256: hash(content) }); }
  add('approvedExecutableRoot', 'helper.mjs', 'export const trusted = true;');
  add('approvedToolDependencyRoot', 'tool.mjs', 'export const tool = true;');
  add('candidateDataRoot', 'migration.sql', 'ALTER TABLE fixture ADD COLUMN optional text;');
  add('candidateDataRoot', 'catalog.json', '{"tables":["fixture"]}');
  const rootsHashes = () => Object.fromEntries(TRUSTED_ROOTS.map(k => [k, rootManifestDigest(files[k])]));
  return { dir, roots, files, rootsHashes };
}
test('actual SQL/catalog bytes inspected, not executed; content changes require new approved hashes', t => {
  const s = snapshot(t); const result = verifyRootsOffline({ ...s, rootsHashes: s.rootsHashes() });
  assert.equal(result.verifiedSnapshot, true); assert.deepEqual(result.inspectedData.map(f => f.path), ['catalog.json', 'migration.sql']);
  writeFileSync(join(s.roots.candidateDataRoot, 'migration.sql'), 'ALTER TABLE changed;');
  assert.throws(() => verifyRootsOffline({ ...s, rootsHashes: s.rootsHashes() }), /checksum/);
});
test('candidate helper/node_modules cannot change executed code; unexpected files denied', t => {
  const s = snapshot(t); const before = readFileSync(join(s.roots.approvedExecutableRoot, 'helper.mjs'), 'utf8');
  writeFileSync(join(s.roots.candidateDataRoot, 'helper.mjs'), 'throw new Error("MUST NEVER EXECUTE");');
  assert.throws(() => verifyRootsOffline({ ...s, rootsHashes: s.rootsHashes() }), /Unexpected/);
  rmSync(join(s.roots.candidateDataRoot, 'helper.mjs')); mkdirSync(join(s.roots.candidateDataRoot, 'node_modules'));
  writeFileSync(join(s.roots.candidateDataRoot, 'node_modules', 'evil.mjs'), 'throw new Error("MUST NEVER EXECUTE");');
  assert.throws(() => verifyRootsOffline({ ...s, rootsHashes: s.rootsHashes() }), /Unexpected/);
  assert.equal(readFileSync(join(s.roots.approvedExecutableRoot, 'helper.mjs'), 'utf8'), before);
});
test('symlinks in root, ancestor and descendants deny; missing roots never pass', t => {
  const s = snapshot(t);
  symlinkSync('/etc/passwd', join(s.roots.candidateDataRoot, 'link'));
  assert.throws(() => verifyRootsOffline({ ...s, rootsHashes: s.rootsHashes() }), /Symlink/);
  rmSync(join(s.roots.candidateDataRoot, 'link')); const linked = join(s.dir, 'linked'); symlinkSync(s.roots.candidateDataRoot, linked);
  assert.throws(() => verifyRootsOffline({ ...s, roots: { ...s.roots, candidateDataRoot: linked }, rootsHashes: s.rootsHashes() }), /Symlink/);
  mkdirSync(join(s.roots.candidateDataRoot, 'sub'));
  assert.throws(() => verifyRootsOffline({ ...s, roots: { ...s.roots, candidateDataRoot: join(linked, 'sub') }, rootsHashes: s.rootsHashes() }), /Symlink/);
  assert.throws(() => verifyRootsOffline({ ...s, roots: { ...s.roots, candidateDataRoot: join(s.dir, 'absent') }, rootsHashes: s.rootsHashes() }));
});
test('changed approved helper/dependency, missing manifest files, bad manifests and nonempty output deny', t => {
  const s = snapshot(t);
  const original = readFileSync(join(s.roots.approvedToolDependencyRoot, 'tool.mjs'));
  writeFileSync(join(s.roots.approvedToolDependencyRoot, 'tool.mjs'), 'changed');
  assert.throws(() => verifyRootsOffline({ ...s, rootsHashes: s.rootsHashes() }), /checksum/);
  writeFileSync(join(s.roots.approvedToolDependencyRoot, 'tool.mjs'), original);
  s.files.candidateDataRoot.push({ path: 'absent.sql', sha256: 'a'.repeat(64) });
  assert.throws(() => verifyRootsOffline({ ...s, rootsHashes: s.rootsHashes() }), /Missing/);
  assert.throws(() => rootManifestDigest([{ path: '../escape', sha256: 'a'.repeat(64) }]));
  assert.throws(() => rootManifestDigest([s.files.candidateDataRoot[0], s.files.candidateDataRoot[0]]));
});

test('composed snapshot binds privileged inventory to approved file bytes', t => {
  const s = snapshot(t); const input = valid(); input.roots = s.roots;
  input.rootsHashes = s.rootsHashes(); input.policy.rootsHashes = s.rootsHashes();
  input.privilegedInventory = {
    privilegedImports: [{ root: 'approvedExecutableRoot', ...s.files.approvedExecutableRoot[0] }],
    subprocesses: [], dataReads: [{ root: 'candidateDataRoot', ...s.files.candidateDataRoot[0] }], noRuntimeRewiring: true,
  };
  assert.equal(verifyHelperSnapshot(input, s.files).verifiedSnapshot, true);
  input.privilegedInventory.privilegedImports[0].sha256 = 'f'.repeat(64);
  assert.throws(() => verifyHelperSnapshot(input, s.files), /approved root manifest/);
});
test('private output must be empty even when its nonempty manifest is approved', t => {
  const s = snapshot(t);
  writeFileSync(join(s.roots.privateOutputRoot, 'output.txt'), 'unexpected');
  s.files.privateOutputRoot.push({ path: 'output.txt', sha256: hash('unexpected') });
  assert.throws(() => verifyRootsOffline({ ...s, rootsHashes: s.rootsHashes() }), /start empty/);
});
test('private output rejects entries the manifest cannot see, including empty directories', t => {
  const s = snapshot(t);
  // An empty directory has no manifest entry, so a file-only check would let
  // the root pass while it is not empty.
  mkdirSync(join(s.roots.privateOutputRoot, 'pre-created'));
  assert.throws(() => verifyRootsOffline({ ...s, rootsHashes: s.rootsHashes() }), /start empty/);
  rmSync(join(s.roots.privateOutputRoot, 'pre-created'), { recursive: true });
  mkdirSync(join(s.roots.privateOutputRoot, 'nested', 'deeper'), { recursive: true });
  assert.throws(() => verifyRootsOffline({ ...s, rootsHashes: s.rootsHashes() }), /start empty/);
});
function expectUnexpectedInputInChild(s, timeout = 5000) {
  const contract = new URL('./helper-input-contract.mjs', import.meta.url).href;
  const source = `
    import { verifyRootsOffline } from ${JSON.stringify(contract)};
    const roots = ${JSON.stringify(s.roots)};
    const rootsHashes = ${JSON.stringify(s.rootsHashes())};
    const files = ${JSON.stringify(s.files)};
    try {
      verifyRootsOffline({ roots, rootsHashes, files });
      process.stderr.write('verification unexpectedly passed');
      process.exitCode = 1;
    } catch (error) {
      const message = String(error?.message ?? error);
      process.stderr.write(message);
      process.exitCode = /Unexpected input file/.test(message) ? 0 : 1;
    }
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, `status ${result.status}: ${result.stderr}`);
  assert.match(result.stderr, /Unexpected input file/);
}
test('named pipes in input roots deny immediately without blocking', t => {
  const s = snapshot(t);
  execFileSync('mkfifo', [join(s.roots.candidateDataRoot, 'pipe')]);
  expectUnexpectedInputInChild(s);
});
test('unix sockets in input roots deny as unexpected input', async t => {
  const s = snapshot(t);
  const socketPath = join(s.roots.candidateDataRoot, 'socket');
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  try {
    expectUnexpectedInputInChild(s);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
