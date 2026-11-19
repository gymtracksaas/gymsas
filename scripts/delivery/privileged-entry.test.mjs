import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync, openSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { rootManifestDigest, verifyHelperSnapshot, TRUSTED_ROOTS } from './helper-input-contract.mjs';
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

// Add a file and refresh both policy root digests so a later snapshot passes.
// Execution tests need the snapshot to succeed; otherwise they would pass on
// the digest check rather than the execution-identity check under test.
function addFile(s, root, path, content) {
  writeFileSync(join(s.roots[root], path), content);
  s.files[root].push({ path, sha256: hash(content) });
  const hashes = Object.fromEntries(TRUSTED_ROOTS.map(k => [k, rootManifestDigest(s.files[k])]));
  s.input.rootsHashes = hashes;
  s.input.policy.rootsHashes = hashes;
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
  // The private root is verified empty, so a child directory cannot exist and
  // is denied instead of failing later with a raw ENOENT.
  assert.throws(run(`${s.roots.privateOutputRoot}/run`), /PRIVILEGED_ENTRY_DENIED: private output is verified empty/);
  assert.equal(String(run(s.roots.privateOutputRoot)()), trustedPath);
});

test('private output must be empty before every privileged invocation, not just the first', t => {
  const s = snapshot(t);
  const run = () => runPrivileged({
    input: s.input, files: s.files, program: 'node',
    args: ['--input-type=module', '-e', "import { writeFileSync } from 'node:fs'; writeFileSync('artifact.txt', 'output')"],
    encoding: 'utf8', cwd: s.roots.privateOutputRoot,
  });
  // The first call starts from the verified-empty root and may write output.
  String(run());
  assert.equal(readFileSync(join(s.roots.privateOutputRoot, 'artifact.txt'), 'utf8'), 'output');
  // The same snapshot and roots are re-verified on the next call. Output left
  // in the private root is a blocker, not reusable state or input.
  assert.throws(run, /HELPER_INPUT_DENIED: Private output must start empty/);
  rmSync(join(s.roots.privateOutputRoot, 'artifact.txt'));
  // Draining the root restores the per-invocation contract.
  assert.doesNotThrow(run);
  rmSync(join(s.roots.privateOutputRoot, 'artifact.txt'));
});

test('node inline eval cannot smuggle loaders and stdin or flag-only execution is denied', t => {
  const s = snapshot(t);
  const sentinel = join(s.dir, 'loader-executed.txt');
  const payload = `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(sentinel)}, 'executed');`;
  addFile(s, 'candidateDataRoot', 'loader.mjs', payload);
  // The snapshot passes: only the node argument rule under test can deny.
  assert.equal(verifyHelperSnapshot(s.input, s.files).verifiedSnapshot, true);
  const loader = join(s.roots.candidateDataRoot, 'loader.mjs');
  const run = args => () => runPrivileged({
    input: s.input, files: s.files, program: 'node', args, encoding: 'utf8', cwd: s.roots.privateOutputRoot,
  });
  // Reproduction: node executes a loader supplied after inline code, so a
  // scan that stops at `-e` leaves this reachable (verified against node 24).
  execFileSync(process.execPath, ['-e', '0', `--import=${loader}`], { stdio: 'pipe' });
  assert.equal(existsSync(sentinel), true, 'reproduction must show the post-eval import executes');
  rmSync(sentinel);
  for (const args of [
    ['-e', '0', `--import=${loader}`],
    ['-e', '0', `--require=${loader}`],
    ['-e', '0', '--loader', loader],
    ['-e', '0', '-r', loader],
    ['--eval=0', `--import=${loader}`],
  ]) assert.throws(run(args), /module-loading option denied/);
  assert.equal(existsSync(sentinel), false, 'post-eval module loaders must not execute');
  // No script and no inline code means stdin (empty argv, `-`, or `--`).
  assert.throws(run([]), /stdin execution denied/);
  assert.throws(run(['-']), /stdin execution denied/);
  assert.throws(run(['--']), /stdin execution denied/);
  // Flag-only invocations are not an execution identity either.
  assert.throws(run(['--version']), /requires inline code or an approved script/);
  // Inline code from the trusted caller still runs.
  assert.equal(String(run(['--input-type=module', '-e', printEnv('PATH')])()), trustedPath);
});

test('node print options cannot fall back to stdin when the expression is missing', t => {
  const s = snapshot(t);
  const sentinel = join(s.dir, 'node-stdin-executed.txt');
  // A CommonJS payload: node's print/eval stdin path evaluates stdin as the
  // inline program, where `require` is available.
  const payload = `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'stdin-executed');`;
  // Reproduction: node 24.18 reads the program from stdin when a print option
  // has no expression. A missing value, a bare `--`, and an empty separate
  // value all take that path, and `--print=<text>` ignores its attached text
  // instead of evaluating it.
  for (const args of [['-p'], ['--print'], ['--print='], ['--print=1+1'], ['-p', ''], ['--print', '--']]) {
    rmSync(sentinel, { force: true });
    execFileSync(process.execPath, args, { input: payload, stdio: 'pipe' });
    assert.equal(existsSync(sentinel), true, `reproduction must show ${args.join(' ')} executes stdin`);
  }
  rmSync(sentinel, { force: true });
  // The trusted entry receives stdio from the caller. A readable stdin must not
  // become the program because a print spelling omitted its expression.
  const stdinPath = join(s.dir, 'node-stdin.mjs');
  writeFileSync(stdinPath, payload);
  const fd = openSync(stdinPath, 'r');
  t.after(() => closeSync(fd));
  const run = args => () => runPrivileged({
    input: s.input, files: s.files, program: 'node', args,
    stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8', cwd: s.roots.privateOutputRoot,
  });
  for (const args of [
    ['-p'], ['--print'], ['--print='], ['--print=1+1'], ['-p', ''], ['--print', ''], ['-p', '--'], ['-pe'],
  ]) assert.throws(run(args), /inline expression|stdin execution denied/);
  assert.equal(existsSync(sentinel), false, 'stdin must not execute');
  // Legitimate inline code and approved scripts still run.
  assert.equal(String(run(['-p', '2+2'])()).trim(), '4');
  assert.equal(String(run(['--print', '1+1'])()).trim(), '2');
  assert.equal(String(run(['--eval=process.stdout.write("eval-ok")'])()), 'eval-ok');
  assert.equal(String(run([join(s.roots.approvedExecutableRoot, 'helper.mjs')])()), '');
  assert.equal(existsSync(sentinel), false);
});

test('bash stdin in combined short options is denied even with an approved script argument', t => {
  const s = snapshot(t);
  const sentinel = join(s.dir, 'bash-stdin-executed.txt');
  const scriptBody = "printf 'approved-script'";
  addFile(s, 'approvedExecutableRoot', 'approved.sh', scriptBody);
  // Register the script as an approved subprocess identity, so the snapshot
  // and approved-script checks pass and only the option parsing under test can
  // deny these calls.
  s.input.privilegedInventory.subprocesses.push({
    root: 'approvedExecutableRoot', path: 'approved.sh', sha256: hash(scriptBody),
  });
  assert.equal(verifyHelperSnapshot(s.input, s.files).verifiedSnapshot, true);
  const script = join(s.roots.approvedExecutableRoot, 'approved.sh');
  const payload = `printf executed > '${sentinel}'`;

  // Reproduction: with `-s` present bash reads the program from stdin and the
  // approved script argument becomes a positional parameter. A scan that only
  // rejects a lone `-s` therefore leaves `-es` (and `-is`) executable.
  execFileSync('/usr/bin/bash', ['-es', script], { input: payload, stdio: 'pipe' });
  assert.equal(existsSync(sentinel), true, 'reproduction must show combined -es executes stdin');
  rmSync(sentinel);

  // The trusted entry receives stdio from the caller. Supplying a readable
  // stdin must not let combined option spellings execute it.
  const stdinPath = join(s.dir, 'stdin.sh');
  writeFileSync(stdinPath, payload);
  const fd = openSync(stdinPath, 'r');
  t.after(() => closeSync(fd));
  const run = args => () => runPrivileged({
    input: s.input, files: s.files, program: 'bash', args,
    stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8', cwd: s.roots.privateOutputRoot,
  });
  for (const args of [
    ['-s', script],
    ['-es', script],
    ['-is', script],
    ['-so', 'errexit', script],
    ['--stdin', script],
  ]) assert.throws(run(args), /stdin execution denied/);
  assert.equal(existsSync(sentinel), false, 'stdin must not execute');

  // Legitimate approved usage is unchanged: the script file runs, not stdin,
  // including option clusters and options that consume a separate value.
  for (const args of [[script], ['-e', script], ['-o', 'errexit', script]]) {
    assert.equal(String(run(args)()), 'approved-script');
  }
  assert.equal(existsSync(sentinel), false);
});

test('candidate data scripts and unlisted approved files cannot be executed', t => {
  const s = snapshot(t);
  const candidateSentinel = join(s.dir, 'candidate-executed.txt');
  const unlistedSentinel = join(s.dir, 'unlisted-executed.txt');
  const payload = sentinel => `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(sentinel)}, 'executed');`;
  addFile(s, 'candidateDataRoot', 'evil.mjs', payload(candidateSentinel));
  addFile(s, 'approvedExecutableRoot', 'unlisted.mjs', payload(unlistedSentinel));
  // Both manifests now match their policy digests, so snapshot verification
  // passes; only the approved-execution-identity check can deny these calls.
  assert.equal(verifyHelperSnapshot(s.input, s.files).verifiedSnapshot, true);
  const run = (program, args) => () => runPrivileged({
    input: s.input, files: s.files, program, args, encoding: 'utf8', cwd: s.roots.privateOutputRoot,
  });
  assert.throws(run('node', [join(s.roots.candidateDataRoot, 'evil.mjs')]), /approved executable identity/);
  assert.throws(run('node', ['../candidateDataRoot/evil.mjs']), /approved executable identity/);
  assert.throws(run('node', ['--', join(s.roots.candidateDataRoot, 'evil.mjs')]), /approved executable identity/);
  assert.throws(run('node', ['--require', join(s.roots.candidateDataRoot, 'evil.mjs'), '--version']), /module-loading option denied/);
  assert.throws(run('node', [`--import=${join(s.roots.candidateDataRoot, 'evil.mjs')}`, '--version']), /module-loading option denied/);
  assert.throws(run('bash', [join(s.roots.candidateDataRoot, 'evil.mjs')]), /approved executable identity/);
  assert.throws(run('bash', ['-c', 'echo must-not-run']), /command string denied/);
  // An approved-root file that the reviewed inventory never listed is still
  // not an approved execution identity.
  assert.throws(run('node', [join(s.roots.approvedExecutableRoot, 'unlisted.mjs')]), /approved executable identity/);
  assert.equal(existsSync(candidateSentinel), false, 'candidate script must not run');
  assert.equal(existsSync(unlistedSentinel), false, 'unlisted approved-root script must not run');
  // The inventory-listed approved helper remains executable.
  assert.equal(String(runPrivileged({
    input: s.input, files: s.files, program: 'node',
    args: [join(s.roots.approvedExecutableRoot, 'helper.mjs')],
    encoding: 'utf8', cwd: s.roots.privateOutputRoot,
  })), '');
});

test('loader env, relative cwd and unknown capability fail closed with stable codes', t => {
  const s = snapshot(t);
  assert.throws(() => runPrivileged({ input: s.input, files: s.files, program: 'node', args: ['--version'], cwd: s.roots.privateOutputRoot, env: { LD_PRELOAD: '/evil.so' } }), /PRIVILEGED_ENTRY_DENIED/);
  // Non-string arguments fail with the stable entry code before option parsing
  // inspects their text.
  assert.throws(() => runPrivileged({ input: s.input, files: s.files, program: 'node', args: ['-p', 0], cwd: s.roots.privateOutputRoot }), /PRIVILEGED_ENTRY_DENIED: Arguments must be strings/);
  assert.throws(() => runPrivileged({ input: s.input, files: s.files, program: 'node', args: ['--version'], cwd: 'relative/path' }), /PRIVILEGED_ENTRY_DENIED/);
  assert.throws(() => runPrivileged({ input: s.input, files: s.files, program: 'node', args: ['--version'], cwd: s.roots.privateOutputRoot, capability: 'everything' }), /PRIVILEGED_ENTRY_DENIED/);
});

test('entry config digest is stable, 64 hex, and capability keys never include loader or secret unions', () => {
  assert.match(entryConfigDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(capabilityKeys('default'), ['LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR']);
  for (const key of capabilityKeys('sops')) assert.ok(key !== 'VERCEL_TOKEN' && key !== 'MIGRATION_DATABASE_URL');
  for (const key of capabilityKeys('hosting')) assert.ok(key !== 'SOPS_AGE_KEY');
});
