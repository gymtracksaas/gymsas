import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ENTRY_CONFIG, approvedExecutionRoots, entryConfigDigest } from './privileged-entry.mjs';

// The installation manifest is a reviewed claim, not executable authority.
// These checks keep its recorded digests, versions and gaps from drifting away
// from the repository they describe; they do not verify a live installation.
const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const manifest = JSON.parse(read('scripts/delivery/policy-installation.manifest.json'));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('recorded entry-config digest is the executable entry configuration', () => {
  assert.match(manifest.entryConfigDigest, /^[a-f0-9]{64}$/);
  assert.equal(manifest.entryConfigDigest, entryConfigDigest);
  assert.match(manifest.entryConfigDigestSource, new RegExp(`entryVersion ${ENTRY_CONFIG.entryVersion}\\b`));
  assert.deepEqual(ENTRY_CONFIG.approvedExecutionRoots, approvedExecutionRoots);
  assert.deepEqual([...approvedExecutionRoots], ['approvedExecutableRoot', 'approvedToolDependencyRoot']);
  assert.match(manifest.entryConfigDigestSource, /configuration identity only/i);
  for (const separate of ['executable paths', 'module bytes', 'policy SHAs', 'account restrictions']) {
    assert.ok(manifest.entryConfigDigestSource.includes(separate), `entry identity scope must name ${separate} as separate`);
  }
});

test('recorded node and pnpm pins match the repository declarations', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(manifest.pnpm.version, pkg.packageManager.replace(/^pnpm@/, ''));
  const [major, minor] = pkg.engines.node.split('.');
  assert.equal(manifest.node.version, `${major}.${minor}.0`);
  const installer = read(manifest.node.installer);
  assert.match(installer, new RegExp(`node-v${manifest.node.version.replaceAll('.', '\\.')}-linux-`));
});

test('recorded lockfile digest matches pnpm-lock.yaml', () => {
  assert.equal(manifest.pnpm.lockfile, 'pnpm-lock.yaml');
  const lockfileSha256 = sha256(readFileSync(new URL('pnpm-lock.yaml', root)));
  assert.equal(manifest.pnpm.lockfileSha256, lockfileSha256, `lockfile digest mismatch; expected SHA-256: ${lockfileSha256}`);
});

test('install-tools.sh installs the versions and checksums the manifest records', () => {
  const script = read('scripts/delivery/install-tools.sh');
  assert.ok(script.includes(`sops-${manifest.sops.version}.linux.`), 'SOPS release tag drifted from the manifest');
  for (const [arch, checksum] of Object.entries(manifest.sops.checksums)) {
    assert.ok(script.includes(checksum), `install-tools.sh does not use the recorded ${arch} SOPS checksum`);
  }
  assert.ok(script.includes(`vercel@${manifest.vercel.version}`), 'Vercel version drifted from the manifest');
  assert.ok(script.includes('--ignore-scripts'), 'privileged install must not run candidate package hooks');
  assert.ok(existsSync(fileURLToPath(new URL(manifest.node.installer, root))));
});

test('activation stays disabled and recorded capability gaps stay visible', () => {
  assert.equal(manifest.activation, 'disabled');
  for (const gap of ['vercel', 'postgresClient', 'nodeBinary']) assert.equal(manifest[gap].status, 'gap-recorded', `${gap} must be closed by review, not silently dropped`);
  // The privileged Node executable is this process's runtime, not an approved
  // absolute path; the manifest must keep that provenance gap explicit.
  assert.match(manifest.nodeBinary.runtimePath, /process\.execPath/);
  assert.match(manifest.nodeBinary.gap, /approved absolute Node path/i);
  assert.ok(Array.isArray(manifest.ownerActionsPending) && manifest.ownerActionsPending.length >= 3);
});
