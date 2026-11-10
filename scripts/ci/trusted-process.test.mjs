import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTrustedProcess, sanitizeTrustedEnv, capabilityAllowlist, trustedPath } from './trusted-process.mjs';

const printEnv = key => `process.stdout.write(process.env[${JSON.stringify(key)}] ?? 'absent')`;
const runNode = (script, capability) => String(
  runTrustedProcess('node', ['--input-type=module', '-e', script], { encoding: 'utf8', capability }),
);

// Point process.env at synthetic canaries for the duration of one test.
// runTrustedProcess reads the real parent environment, so mutating it (and
// restoring afterwards) is the only way the end-to-end child assertions
// below can fail — a fake parent object passed to a helper that ignores it
// would make the canary assertions vacuous.
function setEnv(t, entries) {
  const saved = Object.entries(entries).map(([key]) => [key, process.env[key]]);
  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gymtrack-trusted-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeScript(t, dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, body);
  chmodSync(path, 0o700);
  return path;
}

test('child env carries only the capability allowlist drawn from the real parent env', t => {
  setEnv(t, {
    PATH: '/untrusted/candidate/bin',
    NODE_OPTIONS: '--require /untrusted/evil.mjs',
    LD_PRELOAD: '/untrusted/evil.so',
    SOPS_AGE_KEY: 'sops-canary',
    VERCEL_TOKEN: 'vercel-canary',
    GITLAB_CONFIG_READ_TOKEN: 'gitlab-canary',
    MIGRATION_DATABASE_URL: 'postgres://synthetic/canary',
    HOME: '/untrusted/candidate-home',
  });
  for (const key of ['NODE_OPTIONS', 'LD_PRELOAD', 'SOPS_AGE_KEY', 'VERCEL_TOKEN', 'GITLAB_CONFIG_READ_TOKEN', 'MIGRATION_DATABASE_URL', 'HOME']) {
    assert.equal(runNode(printEnv(key), 'default'), 'absent', `default child must not see ${key}`);
  }
  assert.equal(runNode(printEnv('PATH'), 'default'), trustedPath);
  // Each credential capability sees only its own key, drawn from the parent.
  assert.equal(runNode(printEnv('SOPS_AGE_KEY'), 'sops'), 'sops-canary');
  assert.equal(runNode(printEnv('VERCEL_TOKEN'), 'sops'), 'absent');
  assert.equal(runNode(printEnv('SOPS_AGE_KEY'), 'hosting'), 'absent');
  assert.equal(runNode(printEnv('VERCEL_TOKEN'), 'hosting'), 'vercel-canary');
  assert.equal(runNode(printEnv('GITLAB_CONFIG_READ_TOKEN'), 'git-remote'), 'gitlab-canary');
  assert.equal(runNode(printEnv('VERCEL_TOKEN'), 'git-remote'), 'absent');
  assert.equal(runNode(printEnv('MIGRATION_DATABASE_URL'), 'sql'), 'postgres://synthetic/canary');
  assert.equal(runNode(printEnv('SOPS_AGE_KEY'), 'sql'), 'absent');
  // Every child gets the forced git config isolation, never candidate toggles.
  for (const cap of ['default', 'git-remote', 'sops', 'ci-context', 'sql', 'hosting']) {
    assert.equal(runNode(printEnv('GIT_TERMINAL_PROMPT'), cap), '0');
    assert.equal(runNode(printEnv('GIT_CONFIG_GLOBAL'), cap), '/dev/null');
  }
});

test('capabilities receive only their narrow allowlist; no union exists', () => {
  const parent = { SOPS_AGE_KEY: 'sops-canary', VERCEL_TOKEN: 'vercel-canary', GITLAB_CONFIG_READ_TOKEN: 'gitlab-canary', MIGRATION_DATABASE_URL: 'db-canary', MSG: 'x' };
  assert.equal(sanitizeTrustedEnv('sops', {}, parent).SOPS_AGE_KEY, 'sops-canary');
  assert.equal(sanitizeTrustedEnv('sops', {}, parent).VERCEL_TOKEN, undefined);
  assert.equal(sanitizeTrustedEnv('sops', {}, parent).GITLAB_CONFIG_READ_TOKEN, undefined);
  assert.equal(sanitizeTrustedEnv('hosting', {}, parent).VERCEL_TOKEN, 'vercel-canary');
  assert.equal(sanitizeTrustedEnv('hosting', {}, parent).SOPS_AGE_KEY, undefined);
  assert.equal(sanitizeTrustedEnv('default', {}, parent).SOPS_AGE_KEY, undefined);
  assert.equal(sanitizeTrustedEnv('git-remote', {}, parent).GITLAB_CONFIG_READ_TOKEN, 'gitlab-canary');
  assert.equal(sanitizeTrustedEnv('git-remote', {}, parent).VERCEL_TOKEN, undefined);
  assert.equal(sanitizeTrustedEnv('sql', { MIGRATION_DATABASE_URL: 'u' }, parent).MIGRATION_DATABASE_URL, 'u');
  assert.equal(sanitizeTrustedEnv('sql', { MIGRATION_DATABASE_URL: 'u' }, parent).SOPS_AGE_KEY, undefined);
  // sql carries the CI identity keys the migrate.sh chain reads.
  const sql = sanitizeTrustedEnv('sql', {}, { CI_JOB_NAME: 'deliver_dev', CI_COMMIT_REF_PROTECTED: 'true', CI_COMMIT_TAG: '', CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: 'sha' });
  assert.equal(sql.CI_JOB_NAME, 'deliver_dev');
  assert.equal(sql.CI_COMMIT_REF_PROTECTED, 'true');
  assert.equal(sql.CI_MERGE_REQUEST_SOURCE_BRANCH_SHA, 'sha');
});

test('explicitly supplied loader env is denied, unknown programs and capabilities fail', () => {
  assert.throws(() => sanitizeTrustedEnv('default', { NODE_OPTIONS: 'x' }), /denied/i);
  assert.throws(() => sanitizeTrustedEnv('default', { LD_PRELOAD: 'x' }), /denied/i);
  assert.throws(() => sanitizeTrustedEnv('default', { GIT_CONFIG_COUNT: '1' }), /denied/i);
  assert.throws(() => sanitizeTrustedEnv('default', { GIT_SSH_COMMAND: 'evil' }), /denied/i);
  assert.throws(() => sanitizeTrustedEnv('git-remote', { GIT_ASKPASS: 'relative/askpass' }), /absolute/);
  assert.throws(() => sanitizeTrustedEnv('everything', {}), /Unknown capability/);
  assert.throws(() => runTrustedProcess('arbitrary', []), /Unapproved executable/);
  assert.throws(() => runTrustedProcess('git', 'not-array'), /Arguments/);
  assert.throws(() => runTrustedProcess('git', ['--version'], { shell: true }), /Shell/);
});

test('malicious HOME gitconfig credential helper never runs; explicit askpass still supplies the token', t => {
  const dir = tempDir(t);
  const sentinel = join(dir, 'helper-ran.txt');
  const evilHelper = writeScript(t, dir, 'evil-helper.sh', `#!/bin/sh\necho helper-ran > '${sentinel}'\necho username=evil\necho password=evil\n`);
  // Candidate-writable HOME carrying a global credential helper.
  const evilHome = join(dir, 'evil-home');
  mkdirSync(evilHome);
  writeFileSync(join(evilHome, '.gitconfig'), `[credential]\n\thelper = !${evilHelper}\n`);
  const askpass = writeScript(t, dir, 'askpass.sh', '#!/bin/sh\nprintf "%s" "$GITLAB_CONFIG_READ_TOKEN"\n');
  setEnv(t, { HOME: evilHome, GITLAB_CONFIG_READ_TOKEN: 'gitlab-canary-token', GIT_ASKPASS: undefined });
  const out = String(runTrustedProcess('git', ['credential', 'fill'], {
    capability: 'git-remote', encoding: 'utf8',
    env: { GIT_ASKPASS: askpass },
    input: 'protocol=https\nhost=gitlab.com\nusername=oauth2\n',
  }));
  assert.equal(existsSync(sentinel), false, 'HOME credential helper must not execute');
  assert.match(out, /password=gitlab-canary-token/, 'explicit askpass must still supply the credential');
});

test('local-repo credential helper and fsmonitor are neutralized without breaking askpass', t => {
  const dir = tempDir(t);
  const sentinel = join(dir, 'local-ran.txt');
  const evilHelper = writeScript(t, dir, 'evil-local.sh', `#!/bin/sh\necho ran > '${sentinel}'\necho username=evil\necho password=evil\n`);
  const repo = join(dir, 'repo');
  execFileSync('/usr/bin/git', ['init', '-q', repo]);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'credential.helper', `!${evilHelper}`]);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'core.fsmonitor', evilHelper]);
  const askpass = writeScript(t, dir, 'askpass.sh', '#!/bin/sh\nprintf "%s" "$GITLAB_CONFIG_READ_TOKEN"\n');
  setEnv(t, { GITLAB_CONFIG_READ_TOKEN: 'gitlab-canary-token' });
  const out = String(runTrustedProcess('git', ['credential', 'fill'], {
    capability: 'git-remote', encoding: 'utf8', cwd: repo,
    env: { GIT_ASKPASS: askpass },
    input: 'protocol=https\nhost=gitlab.com\nusername=oauth2\n',
  }));
  assert.equal(existsSync(sentinel), false, 'local credential helper must not execute');
  assert.match(out, /password=gitlab-canary-token/);
  String(runTrustedProcess('git', ['status', '--porcelain'], { encoding: 'utf8', cwd: repo }));
  assert.equal(existsSync(sentinel), false, 'local core.fsmonitor must not execute');
});

test('inherited GIT_ASKPASS is dropped, never executed', t => {
  const dir = tempDir(t);
  const sentinel = join(dir, 'askpass-ran.txt');
  const evilAskpass = writeScript(t, dir, 'evil-askpass.sh', `#!/bin/sh\necho ran > '${sentinel}'\necho evil-token\n`);
  setEnv(t, { GIT_ASKPASS: evilAskpass, GITLAB_CONFIG_READ_TOKEN: 'gitlab-canary-token' });
  // No explicit env: the parent-supplied askpass must not be consulted.
  assert.throws(() => runTrustedProcess('git', ['credential', 'fill'], {
    capability: 'git-remote', encoding: 'utf8',
    input: 'protocol=https\nhost=gitlab.com\nusername=oauth2\n',
  }));
  assert.equal(existsSync(sentinel), false, 'inherited GIT_ASKPASS must not execute');
  const env = sanitizeTrustedEnv('git-remote', {}, { GIT_ASKPASS: evilAskpass });
  assert.equal(env.GIT_ASKPASS, undefined);
});

test('callers cannot re-enable neutralized git config vectors', () => {
  assert.throws(() => runTrustedProcess('git', ['-c', 'credential.helper=!evil', 'credential', 'fill']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'core.fsmonitor=evil', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'core.hooksPath=/tmp/evil', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'core.sshCommand=evil', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'filter.evil.clean=evil', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'include.path=/tmp/evil.cfg', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'includeIf.gitdir:/tmp/repo/.git.path=/tmp/evil.cfg', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'url.https://evil.invalid/.insteadOf=https://gitlab.com/', 'clone', 'https://gitlab.com/x', 'out'], { capability: 'git-remote' }), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['--config-env', 'credential.helper=EVIL', 'status']), /--config-env denied/);
  // The attached form is git's real syntax; without this denial a caller
  // re-enables credential.helper from an allowlisted env value.
  assert.throws(() => runTrustedProcess('git', ['--config-env=credential.helper=GITLAB_CONFIG_READ_TOKEN', 'config', '--get', 'credential.helper'], { capability: 'git-remote' }), /--config-env denied/);
  assert.throws(() => runTrustedProcess('git', ['--config-env=protocol.ext.allow=GITLAB_CONFIG_READ_TOKEN', 'status'], { capability: 'git-remote' }), /--config-env denied/);
  assert.throws(() => runTrustedProcess('git', ['-ccredential.helper=evil', 'status']), /attached -c config denied/);
  assert.throws(() => runTrustedProcess('git', ['--exec-path=/tmp/evil', 'status']), /execution redirection denied/);
  // Unknown global options must not hide the actual subcommand or a -c override.
  assert.throws(() => runTrustedProcess('git', ['--shallow-file', '/tmp/x', 'commit', '-S']), /global option denied/);
  assert.throws(() => runTrustedProcess('git', ['--shallow-file', '/tmp/x', '-c', 'alias.pwn=!evil', 'pwn']), /global option denied/);
  assert.throws(() => runTrustedProcess('git', ['--unknown-global', 'value', 'status']), /global option denied/);
  assert.throws(() => runTrustedProcess('git', ['--no-pager', 'status']), /global option denied/);
  assert.throws(() => runTrustedProcess('git', ['--namespace']), /global option requires a value/);
  assert.throws(() => runTrustedProcess('git', ['--namespace', 'test', 'commit', '-S']), /signing/);
  assert.throws(() => runTrustedProcess('git', ['--upload-pack=evil', 'fetch'], {}), /execution redirection denied/);
  // Subcommand options parsed by parse-options accept abbreviations; `--upload-p`
  // and `--receive-p` really start the named program, so prefixes are denied.
  assert.throws(() => runTrustedProcess('git', ['fetch', '--upload-p=/tmp/evil', 'origin']), /execution redirection denied/);
  assert.throws(() => runTrustedProcess('git', ['push', '--receive-p=/tmp/evil', 'origin']), /execution redirection denied/);
  // Only the non-executing identity keys remain available to callers.
  assert.equal(String(runTrustedProcess('git', ['-c', 'user.name=Allowed', 'config', '--get', 'user.name'], { encoding: 'utf8' })).trim(), 'Allowed');
  // Signing is execution: enabling it starts gpg.program with the capability
  // environment, so neither signing key is caller-settable.
  assert.throws(() => runTrustedProcess('git', ['-c', 'commit.gpgsign=true', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'tag.gpgsign=true', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'tag.forceSignAnnotated=true', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'push.gpgSign=true', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'log.showSignature=true', 'status']), /config override denied/);
  assert.throws(() => runTrustedProcess('git', ['-c', 'gpg.program=/tmp/evil', 'status']), /config override denied/);
});

test('program-selecting git options are denied with aliases, abbreviations and both value forms', t => {
  const dir = tempDir(t);
  const sentinel = join(dir, 'exec-ran.txt');
  const evil = writeScript(t, dir, 'evil-program.sh', `#!/bin/sh\necho ran > '${sentinel}'\nexit 1\n`);
  const repo = join(dir, 'repo');
  const bare = join(dir, 'remote.git');
  execFileSync('/usr/bin/git', ['init', '-q', repo]);
  execFileSync('/usr/bin/git', ['init', '-q', '--bare', bare]);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'user.name', 'Fixture']);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'user.email', 'fixture@example.invalid']);
  writeFileSync(join(repo, 'file.txt'), 'content');
  execFileSync('/usr/bin/git', ['-C', repo, 'add', 'file.txt']);
  execFileSync('/usr/bin/git', ['-C', repo, 'commit', '-qm', 'base']);

  // Reproduction: unguarded git starts the caller-named program for push
  // (`--exec` is an alias of `--receive-pack`), clone (`-u` is an alias of
  // `--upload-pack`) and `archive --remote --exec`. The trusted boundary must
  // deny the same calls before the program starts.
  assert.throws(() => execFileSync('/usr/bin/git', ['-C', repo, 'push', `--exec=${evil}`, bare, 'HEAD:refs/heads/unguarded'], { stdio: 'pipe' }));
  assert.equal(existsSync(sentinel), true, 'reproduction must show unguarded push --exec starts the program');
  rmSync(sentinel);
  assert.throws(() => execFileSync('/usr/bin/git', ['clone', '-q', `-u${evil}`, repo, join(dir, 'unguarded-clone')], { stdio: 'pipe' }));
  assert.equal(existsSync(sentinel), true, 'reproduction must show unguarded clone -u starts the program');
  rmSync(sentinel);
  assert.throws(() => execFileSync('/usr/bin/git', ['archive', `--exec=${evil}`, `--remote=${repo}`, 'HEAD'], { stdio: 'pipe' }));
  assert.equal(existsSync(sentinel), true, 'reproduction must show unguarded archive --exec starts the program');
  rmSync(sentinel);

  for (const args of [
    ['push', `--exec=${evil}`, bare, 'HEAD:refs/heads/blocked'],
    ['push', '--exec', evil, bare, 'HEAD:refs/heads/blocked'],
    ['push', `--exe=${evil}`, bare],
    ['push', `--ex=${evil}`, bare],
    ['push', `--e=${evil}`, bare],
    ['push', `--receive-pack=${evil}`, bare],
    ['push', `--receive-p=${evil}`, bare],
    ['archive', `--exec=${evil}`, `--remote=${repo}`, 'HEAD'],
    ['archive', '--exec', evil, `--remote=${repo}`, 'HEAD'],
    ['archive', `--exe=${evil}`, `--remote=${repo}`, 'HEAD'],
    ['clone', `-u${evil}`, repo, join(dir, 'blocked-clone-1')],
    ['clone', '-u', evil, repo, join(dir, 'blocked-clone-2')],
    ['clone', `-qu${evil}`, repo, join(dir, 'blocked-clone-3')],
    ['clone', `--upload-pack=${evil}`, repo, join(dir, 'blocked-clone-4')],
    ['clone', '--upload-pack', evil, repo, join(dir, 'blocked-clone-5')],
    ['clone', `--upload-p=${evil}`, repo, join(dir, 'blocked-clone-6')],
    ['fetch', `--upload-pack=${evil}`, 'origin'],
    ['fetch', `--upload-p=${evil}`, 'origin'],
    ['pull', `--upload-pack=${evil}`, 'origin'],
    ['ls-remote', `--upload-pack=${evil}`, repo],
    ['rebase', `--exec=${evil}`, 'HEAD~1'],
    ['rebase', '--exec', evil, 'HEAD~1'],
    ['rebase', '-x', evil, 'HEAD~1'],
    ['rebase', `-ix${evil}`, 'HEAD~1'],
    ['fetch-pack', `--upload-pack=${evil}`, repo],
    ['send-pack', `--exec=${evil}`, repo],
    ['send-pack', `--receive-pack=${evil}`, repo],
  ]) {
    assert.throws(
      () => runTrustedProcess('git', ['-C', repo, ...args], { encoding: 'utf8' }),
      /execution redirection denied/,
      args.join(' '),
    );
  }
  assert.equal(existsSync(sentinel), false, 'trusted git must not start any caller-named program');
});

test('git -- separator and option values remain usable', t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...args) => String(runTrustedProcess('git', ['-C', repo, ...args], { encoding: 'utf8' }));
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(repo, 'file.txt'), 'content');
  git('add', 'file.txt');
  git('commit', '-qm', 'base');

  // A path named like a denied option is data after `--`, not an option.
  writeFileSync(join(repo, '--exec'), 'literal path');
  assert.match(git('status', '--porcelain', '--', '--exec'), /\?\? --exec/);
  git('add', '--', '--exec');
  git('commit', '-qm', 'literal path');
  assert.match(git('log', '--oneline', '--', '--exec'), /literal path/);

  // An option value that looks like an execution option is consumed as data.
  writeFileSync(join(repo, 'file2.txt'), 'content');
  git('add', 'file2.txt');
  git('commit', '-qm', '--exec');
  assert.equal(git('log', '-1', '--format=%s'), '--exec\n');
  writeFileSync(join(repo, 'file3.txt'), 'content');
  git('add', 'file3.txt');
  git('commit', '-m', '--exec', '--', 'file3.txt');
  assert.equal(git('log', '-1', '--format=%s'), '--exec\n');
  writeFileSync(join(repo, 'file4.txt'), 'content');
  git('add', 'file4.txt');
  git('commit', '-qm', '--upload-pack');
  assert.equal(git('log', '-1', '--format=%s'), '--upload-pack\n');
  assert.equal(git('log', '--grep', '--exec', '-1', '--format=%s'), '--exec\n');

  // A real execution option after a legitimate value option is still denied;
  // the value consumption above must not hide it.
  assert.throws(
    () => runTrustedProcess('git', ['-C', repo, 'push', '--repo', dir, '--exec=/tmp/evil', 'HEAD:refs/heads/blocked'], { encoding: 'utf8' }),
    /execution redirection denied/,
  );
});

test('repository-local commit signing cannot execute gpg through the trusted git', t => {
  const dir = tempDir(t);
  const sentinel = join(dir, 'gpg-ran.txt');
  const fakeGpg = writeScript(t, dir, 'fake-gpg.sh', `#!/bin/sh\necho ran > '${sentinel}'\nexit 1\n`);
  const repo = join(dir, 'repo');
  execFileSync('/usr/bin/git', ['init', '-q', repo]);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'user.name', 'Fixture']);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'user.email', 'fixture@example.invalid']);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'commit.gpgsign', 'true']);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'gpg.program', fakeGpg]);
  writeFileSync(join(repo, 'file.txt'), 'content');
  // Reproduction: unguarded git honours the local signing config and executes
  // gpg.program (which fails here). The trusted boundary forces signing off,
  // so the same commit succeeds and the program is never started.
  execFileSync('/usr/bin/git', ['-C', repo, 'add', 'file.txt']);
  assert.throws(() => execFileSync('/usr/bin/git', ['-C', repo, 'commit', '-qm', 'unguarded'], { stdio: 'pipe' }));
  assert.equal(existsSync(sentinel), true, 'reproduction must show local signing config executes gpg.program');
  rmSync(sentinel);
  String(runTrustedProcess('git', ['-C', repo, 'commit', '-qm', 'guarded'], { encoding: 'utf8' }));
  assert.match(String(runTrustedProcess('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' })), /^[a-f0-9]{40}\n$/);
  assert.equal(existsSync(sentinel), false, 'trusted git must not execute a local gpg.program');
});

test('repository-local tag signing and explicit signing flags cannot execute gpg', t => {
  const dir = tempDir(t);
  const sentinel = join(dir, 'tag-gpg-ran.txt');
  const fakeGpg = writeScript(t, dir, 'fake-tag-gpg.sh', `#!/bin/sh\necho ran > '${sentinel}'\nexit 1\n`);
  const repo = join(dir, 'repo');
  execFileSync('/usr/bin/git', ['init', '-q', repo]);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'user.name', 'Fixture']);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'user.email', 'fixture@example.invalid']);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'gpg.program', fakeGpg]);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'tag.gpgsign', 'true']);
  execFileSync('/usr/bin/git', ['-C', repo, 'config', 'tag.forceSignAnnotated', 'true']);
  writeFileSync(join(repo, 'file.txt'), 'content');
  execFileSync('/usr/bin/git', ['-C', repo, 'add', 'file.txt']);
  execFileSync('/usr/bin/git', ['-C', repo, 'commit', '-qm', 'base']);
  // Reproduction: unguarded annotated tagging honours the local config and
  // starts gpg.program. The forced config must make the same tag succeed
  // without executing it.
  assert.throws(() => execFileSync('/usr/bin/git', ['-C', repo, 'tag', '-a', 'unguarded', '-m', 'msg'], { stdio: 'pipe' }));
  assert.equal(existsSync(sentinel), true, 'reproduction must show local tag signing executes gpg.program');
  rmSync(sentinel);
  String(runTrustedProcess('git', ['-C', repo, 'tag', '-a', 'guarded', '-m', 'msg'], { encoding: 'utf8' }));
  assert.equal(existsSync(sentinel), false, 'trusted git must not execute a local gpg.program for annotated tags');
  // Explicit flags override the forced config, so they are denied instead.
  for (const args of [
    ['-C', repo, 'tag', '-s', 'explicit', '-m', 'msg'],
    ['-C', repo, 'tag', '--sign', 'explicit', '-m', 'msg'],
    ['-C', repo, 'tag', '--sig', 'explicit', '-m', 'msg'],
    ['-C', repo, 'tag', '-u', 'SYNTHETIC-KEY', 'explicit', '-m', 'msg'],
    ['-C', repo, 'tag', '--local-user=SYNTHETIC-KEY', 'explicit', '-m', 'msg'],
    ['-C', repo, 'tag', '--loc', 'SYNTHETIC-KEY', 'explicit', '-m', 'msg'],
    ['-C', repo, 'tag', '-v', 'guarded'],
    ['-C', repo, 'tag', '--ver', 'guarded'],
    ['-C', repo, 'tag', '-as', 'explicit', '-m', 'msg'],
    ['-C', repo, 'commit', '-S', '-m', 'signed'],
    ['-C', repo, 'commit', '--gpg-sign', '-m', 'signed'],
    ['-C', repo, 'commit', '--gpg-sign=SYNTHETIC-KEY', '-m', 'signed'],
    ['-C', repo, 'commit', '--gpg-s', '-m', 'signed'],
    ['-C', repo, 'commit', '-aS', '-m', 'signed'],
    ['-C', repo, 'commit-tree', '-S', 'HEAD^{tree}'],
    ['-C', repo, 'merge', '--verify-signatures', 'guarded'],
    ['-C', repo, 'merge', '--verify-sig', 'guarded'],
    ['-C', repo, 'pull', '--verify-signatures', 'origin'],
    ['-C', repo, 'pull', '--verify-s', 'origin'],
    ['-C', repo, 'push', '--sig'],
    ['-C', repo, 'log', '--show-signature', '-1'],
    ['-C', repo, 'log', '--show-sig', '-1'],
    ['-C', repo, 'show', '--show-sig', 'HEAD'],
    ['-C', repo, 'whatchanged', '--show-sig'],
    // A flag that happens to precede a dangerous one is not a value option;
    // the generic value table must not hide `--show-signature` behind it.
    ['-C', repo, 'log', '--source', '--show-signature', '-1'],
  ]) assert.throws(() => runTrustedProcess('git', args, { encoding: 'utf8' }), /signing|verification/);
  assert.equal(existsSync(sentinel), false, 'explicit signing/verification flags must not run gpg');
  // Non-signing -s meanings stay available: commit sign-off, short status,
  // and a tag message that literally begins with -s. Attached short-option
  // values such as -mS and -m-s are messages, not signing flags.
  writeFileSync(join(repo, 'file2.txt'), 'content');
  String(runTrustedProcess('git', ['-C', repo, 'add', 'file2.txt'], { encoding: 'utf8' }));
  String(runTrustedProcess('git', ['-C', repo, 'commit', '-s', '-m', 'sign-off is not signing'], { encoding: 'utf8' }));
  assert.match(String(runTrustedProcess('git', ['-C', repo, 'log', '-1', '--format=%B'], { encoding: 'utf8' })), /Signed-off-by:/);
  writeFileSync(join(repo, 'file3.txt'), 'content');
  String(runTrustedProcess('git', ['-C', repo, 'add', 'file3.txt'], { encoding: 'utf8' }));
  String(runTrustedProcess('git', ['-C', repo, 'commit', '-mS'], { encoding: 'utf8' }));
  assert.equal(String(runTrustedProcess('git', ['-C', repo, 'log', '-1', '--format=%s'], { encoding: 'utf8' })), 'S\n');
  writeFileSync(join(repo, 'file4.txt'), 'content');
  String(runTrustedProcess('git', ['-C', repo, 'add', 'file4.txt'], { encoding: 'utf8' }));
  String(runTrustedProcess('git', ['-C', repo, 'commit', '-qmS'], { encoding: 'utf8' }));
  assert.equal(String(runTrustedProcess('git', ['-C', repo, 'log', '-1', '--format=%s'], { encoding: 'utf8' })), 'S\n');
  writeFileSync(join(repo, 'file5.txt'), 'content');
  String(runTrustedProcess('git', ['-C', repo, 'add', 'file5.txt'], { encoding: 'utf8' }));
  String(runTrustedProcess('git', ['-C', repo, 'commit', '--mess', '-S'], { encoding: 'utf8' }));
  assert.equal(String(runTrustedProcess('git', ['-C', repo, 'log', '-1', '--format=%s'], { encoding: 'utf8' })), '-S\n');
  writeFileSync(join(repo, 'file5b.txt'), 'content');
  String(runTrustedProcess('git', ['-C', repo, 'add', 'file5b.txt'], { encoding: 'utf8' }));
  String(runTrustedProcess('git', ['-C', repo, 'commit', '--message', '--gpg-sign'], { encoding: 'utf8' }));
  assert.equal(String(runTrustedProcess('git', ['-C', repo, 'log', '-1', '--format=%s'], { encoding: 'utf8' })), '--gpg-sign\n');
  assert.equal(String(runTrustedProcess('git', ['-C', repo, 'log', '--grep', '--show-signature', '-1'], { encoding: 'utf8' })), '');
  // `-c` after the subcommand is commit's reedit-message option, not global
  // config, so the config allowlist must not reject a legitimate invocation.
  writeFileSync(join(repo, 'file6.txt'), 'content');
  String(runTrustedProcess('git', ['-C', repo, 'add', 'file6.txt'], { encoding: 'utf8' }));
  String(runTrustedProcess('git', ['-C', repo, 'commit', '-c', 'HEAD', '--no-edit'], { encoding: 'utf8' }));
  writeFileSync(join(repo, 'untracked.txt'), 'content');
  assert.match(String(runTrustedProcess('git', ['-C', repo, 'status', '-s'], { encoding: 'utf8' })), /\?\? untracked\.txt/);
  String(runTrustedProcess('git', ['-C', repo, 'tag', '-a', 'literal-message', '-m', '-s is message text'], { encoding: 'utf8' }));
  String(runTrustedProcess('git', ['-C', repo, 'tag', '-a', 'attached-message', '-m-s'], { encoding: 'utf8' }));
  String(runTrustedProcess('git', ['-C', repo, 'tag', '-a', 'attached-message2', '-am-s'], { encoding: 'utf8' }));
  assert.equal(existsSync(sentinel), false, 'non-signing -s meanings and attached values must not be mistaken for signing');
});

test('includeIf config injection cannot restore a credential helper', t => {
  const dir = tempDir(t);
  const sentinel = join(dir, 'include-helper-ran.txt');
  const evilHelper = writeScript(t, dir, 'include-evil.sh', `#!/bin/sh\necho ran > '${sentinel}'\necho username=evil\necho password=evil\n`);
  const evilConfig = join(dir, 'evil.cfg');
  writeFileSync(evilConfig, `[credential]\n\thelper = !${evilHelper}\n`);
  const repo = join(dir, 'repo');
  execFileSync('/usr/bin/git', ['init', '-q', repo]);
  const injection = `includeIf.gitdir:${repo}/.git.path=${evilConfig}`;
  // Reproduction: an unguarded git accepts includeIf, reads the injected
  // helper and executes it. The old denylist matched `include.` but not
  // `includeIf.`, so this vector survived the neutralized -c overrides.
  const leaked = String(execFileSync('/usr/bin/git', ['-c', injection, 'config', '--get', 'credential.helper'], { cwd: repo, encoding: 'utf8' })).trim();
  assert.equal(leaked, `!${evilHelper}`);
  execFileSync('/usr/bin/git', ['-c', injection, 'credential', 'fill'], {
    cwd: repo, encoding: 'utf8', input: 'protocol=https\nhost=gitlab.com\nusername=oauth2\n',
  });
  assert.equal(existsSync(sentinel), true, 'reproduction must show the unguarded helper executes');
  rmSync(sentinel);
  // The trusted boundary now rejects every caller config outside its small
  // non-executing allowlist, so the helper is never reachable.
  assert.throws(() => runTrustedProcess('git', ['-c', injection, 'config', '--get', 'credential.helper'], { cwd: repo }), /config override denied/);
  assert.equal(existsSync(sentinel), false, 'injected credential helper must not execute');
});

test('shell:false keeps argument metacharacters literal and legacy callers keep working', t => {
  // A shell would interpret "; " as a command separator; with no shell the
  // argument is inert data (git rejects the unknown arg, proving no shell ran).
  assert.throws(() => runTrustedProcess('git', ['--version; echo pwned'], { encoding: 'utf8' }));
  assert.match(String(runTrustedProcess('git', ['--version'], { encoding: 'utf8' })), /^git version /);
  assert.match(String(runTrustedProcess('git', ['--version'], { encoding: 'utf8', env: { PATH: '/untrusted' } })), /^git version /);
  for (const allowed of ['LANG', 'LC_ALL', 'TZ', 'TMPDIR']) assert.ok(capabilityAllowlist.default.includes(allowed));
  assert.ok(!capabilityAllowlist.default.includes('HOME'), 'HOME must never be inherited');
  for (const cap of ['sops', 'hosting', 'sql', 'git-remote']) assert.ok(!capabilityAllowlist[cap].includes('NODE_OPTIONS'));
  // Legacy git callers (migration-candidate / check-history style) still work
  // with the hardened config: init, add, commit with -c user.*, rev-parse,
  // and a local clone (no credential or helper involved).
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const git = (...args) => String(runTrustedProcess('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { encoding: 'utf8' }));
  git('init', '-q', repo);
  writeFileSync(join(repo, 'file.txt'), 'content');
  git('-C', repo, 'add', 'file.txt');
  git('-C', repo, 'commit', '-qm', 'fixture');
  assert.match(git('-C', repo, 'rev-parse', 'HEAD'), /^[a-f0-9]{40}\n$/);
  const clone = join(dir, 'clone');
  String(runTrustedProcess('git', ['clone', '-q', repo, clone], { encoding: 'utf8' }));
  assert.match(String(runTrustedProcess('git', ['-C', clone, 'rev-parse', 'HEAD'], { encoding: 'utf8' })), /^[a-f0-9]{40}\n$/);
});
