import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  discoverCircleConfig,
  discoverCircleToken,
  encodeProjectSlugPath,
  fetchDatabaseReceipt,
  fetchJobDetail,
  fetchWorkflowsForPipeline,
  formatEvidenceMarkdown,
  parseActionOutput,
  pipelineSha,
  primaryCheckoutRoot,
  redactSecrets,
  main,
  redactToken,
  resolvePipelineAndWorkflow,
  shaMatchesPipeline,
  verifiedCommitSha,
} from './circleci-inspect.mjs';
import { runTrustedProcess } from './trusted-process.mjs';

test('database receipt follows a provider download redirect without forwarding the API token', async (t) => {
  const artifact = 'https://output.circle-artifacts.com/path';
  const storage = 'https://circleci-tasks-prod.s3.us-east-1.amazonaws.com/path';
  const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.href === artifact) {
      assert.deepEqual(options.headers, { 'Circle-Token': 'test-token' });
      assert.equal(options.redirect, 'manual');
      return new Response(null, { status: 302, headers: { Location: storage } });
    }
    assert.equal(url.href, storage);
    assert.equal(options.headers, undefined);
    assert.equal(options.redirect, 'error');
    return new Response('bound receipt');
  });
  assert.equal(await fetchDatabaseReceipt(artifact, 'test-token'), 'bound receipt');
  assert.equal(mock.mock.callCount(), 2);
});

test('database receipt rejects storage redirects outside the provider bucket', async (t) => {
  const fetcher = t.mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 302,
    headers: { Location: 'https://other-bucket.s3.us-east-1.amazonaws.com/path' },
  }));
  await assert.rejects(fetchDatabaseReceipt('https://output.circle-artifacts.com/path', 'test-token'), /download has an untrusted URL/);
  assert.equal(fetcher.mock.callCount(), 1);
});

test('token discovery prefers process.env.CIRCLE_TOKEN', () => {
  const result = discoverCircleToken({ CIRCLE_TOKEN: 'secret-token' }, { cwd: process.cwd() });
  assert.equal(result.token, 'secret-token');
  assert.equal(result.source, 'env');
});

test('token and project slug discovery reads .env.dev from primary checkout root', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'circleci-inspect-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, '.env.dev'), 'CIRCLE_TOKEN=file-token\nCIRCLE_PROJECT_SLUG=circleci/org1/proj1\n');
  const result = discoverCircleConfig({}, { cwd: dir });
  assert.equal(result.token, 'file-token');
  assert.equal(result.source, 'env-file');
  assert.equal(result.projectSlug, 'circleci/org1/proj1');
});

test('token discovery supports --env-file path', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'circleci-inspect-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const envFile = join(dir, 'custom.env');
  writeFileSync(envFile, 'CIRCLE_TOKEN=custom-token\n');
  const result = discoverCircleToken({}, { cwd: dir, envFile });
  assert.equal(result.token, 'custom-token');
  assert.equal(discoverCircleToken({}, { cwd: dir, envFile: 'custom.env' }).path, envFile);
});

test('token discovery ignores env files outside the checkout and symlinks to them', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'circleci-inspect-'));
  const outside = mkdtempSync(join(tmpdir(), 'circleci-inspect-'));
  t.after(() => {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const envFile = join(outside, 'custom.env');
  writeFileSync(envFile, 'CIRCLE_TOKEN=outside-token\n');
  assert.equal(discoverCircleToken({}, { cwd, envFile }).token, null);
  const link = join(cwd, 'linked.env');
  symlinkSync(envFile, link);
  assert.equal(discoverCircleToken({}, { cwd, envFile: link }).token, null);
});

test('token discovery ignores a directory passed as an env file', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'circleci-inspect-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(discoverCircleToken({}, { envFile: dir }).token, null);
});

test('invalid CLI arguments are rejected before CircleCI requests', async (t) => {
  const fetcher = t.mock.method(globalThis, 'fetch');
  const options = { env: { CIRCLE_TOKEN: 'test-token' } };
  await assert.rejects(main(['evidence', '--sha=--help'], options), /full Git commit SHA/);
  await assert.rejects(main(['logs', '--tail=-2'], options), /non-negative integer/);
  await assert.rejects(main(['status', 'extra'], options), /Expected one of/);
  assert.equal(fetcher.mock.callCount(), 0);
});

test('SHA matching covers vcs and GitLab trigger_parameters', () => {
  const pipeline = {
    vcs: { revision: 'abc123' },
    trigger_parameters: { gitlab: { checkout_sha: 'def456', commit_sha: 'ghi789' } },
  };
  assert.equal(shaMatchesPipeline(pipeline, 'abc123'), true);
  assert.equal(shaMatchesPipeline(pipeline, 'def456'), true);
  assert.equal(shaMatchesPipeline(pipeline, 'ghi789'), true);
  assert.equal(shaMatchesPipeline(pipeline, 'zzz'), false);
  assert.equal(pipelineSha(pipeline), 'abc123');
});

test('classifier SHA lookup accepts historical commits and rejects non-commit objects', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'circleci-history-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  runTrustedProcess('git', ['init', '--quiet'], { cwd });
  for (const message of ['baseline', 'current']) {
    runTrustedProcess('git', [
      '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--quiet', '--allow-empty', '-m', message,
    ], { cwd });
  }
  const resolveRef = (ref) => runTrustedProcess('git', ['rev-parse', ref], {
    cwd,
    encoding: 'utf8',
  }).trim();
  const historical = resolveRef('HEAD^');
  assert.equal(verifiedCommitSha(cwd, historical), historical);
  assert.throws(() => verifiedCommitSha(cwd, resolveRef('HEAD^{tree}')), /local Git commit/);
});

test('project slug discovery uses only exact remote hostnames', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'circleci-remote-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  runTrustedProcess('git', ['init', '--quiet'], { cwd });

  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(String(url));
    return { ok: true, json: async () => ({ items: [] }) };
  });

  const resolveRemote = (remote) => {
    runTrustedProcess('git', ['config', 'remote.origin.url', remote], { cwd });
    return resolvePipelineAndWorkflow({ sha: 'abc123' }, 'fixture-token', cwd, null);
  };

  for (const [host, provider] of [['github.com', 'gh'], ['bitbucket.org', 'bb']]) {
    for (const remote of [
      `https://fixture-user:fixture-password@${host.toUpperCase()}/owner/repo.git`,
      `ssh://git@${host}:22/owner/repo.git`,
      `git@${host}:owner/repo.git`,
      `${host}:owner/repo`,
    ]) {
      await assert.rejects(resolveRemote(remote), /No CircleCI pipeline matches SHA abc123/);
      assert.equal(requests.pop(), `https://circleci.com/api/v2/project/${provider}/owner/repo/pipeline`);
    }

    for (const remote of [
      `https://${host}.example.test/owner/repo.git`,
      `ssh://git@fake-${host}/owner/repo.git`,
      `https://${host}:fixture-password@example.test/owner/repo.git`,
      `https://example.test/${host}/owner/repo.git`,
      `git@${host}.example.test:owner/repo.git`,
      `git@${host}@example.test:owner/repo.git`,
    ]) {
      await assert.rejects(resolveRemote(remote), {
        message: 'Set CIRCLE_PROJECT_SLUG (or pass --project-slug, --pipeline, or --workflow) to query CircleCI for this repository.',
      });
      assert.equal(requests.length, 0);
    }
  }
});

test('project slug encoding preserves path separators and rejects invalid slugs', () => {
  assert.equal(encodeProjectSlugPath('circleci/org1/proj1'), 'circleci/org1/proj1');
  assert.throws(() => encodeProjectSlugPath('only-two/parts'), /Invalid CircleCI project slug/);
});

test('action output parser joins CircleCI v1.1 JSON message arrays and preserves plain text', () => {
  assert.equal(
    parseActionOutput(JSON.stringify([{ message: 'line 1\n' }, { message: 'line 2\n' }])),
    'line 1\nline 2\n',
  );
  assert.equal(parseActionOutput('plain log output'), 'plain log output');
});

test('log redaction removes token', () => {
  const output = redactToken('token=super-secret-value', 'super-secret-value');
  assert.doesNotMatch(output, /super-secret-value/);
  assert.match(output, /\[REDACTED\]/);
});

test('evidence markdown formatting includes required MR template fields', () => {
  const markdown = formatEvidenceMarkdown({
    sha: 'a'.repeat(40),
    pipelineNumber: 42,
    configMatchStatus: 'match',
    workflowUrl: 'https://example.test/workflow',
    jobs: [{ name: 'web-validation', jobNumber: 101, url: 'https://example.test/job/101' }],
    gitlabPipelineId: '99',
  });
  assert.match(markdown, /Final source SHA:/);
  assert.match(markdown, /pipeline `42` \(config: match\)/);
  assert.match(markdown, /\[workflow\]\(https:\/\/example\.test\/workflow\)/);
  assert.match(markdown, /\[`web-validation` \(#101\)\]\(https:\/\/example\.test\/job\/101\)/);
  assert.match(markdown, /pipeline `99`/);
});

test('primaryCheckoutRoot resolves a directory', () => {
  const root = primaryCheckoutRoot(process.cwd());
  assert.ok(typeof root === 'string' && root.length > 0);
});

test('redactSecrets redacts authorization headers and structured secrets', () => {
  assert.equal(
    redactSecrets('Authorization: Basic dXNlcjpwYXNz', []),
    'Authorization: [REDACTED]',
  );
  assert.equal(
    redactSecrets('Authorization: Bearer secret', []),
    'Authorization: [REDACTED]',
  );
  assert.equal(
    redactSecrets('{"token":"super-secret"}', []),
    '{"token":"[REDACTED]"}',
  );
});

test('redactSecrets redacts key=value and JSON secret fields', () => {
  const output = redactSecrets('password=hunter2 "access_token": "abc" token=xyz', []);
  assert.doesNotMatch(output, /hunter2|abc|xyz/);
  assert.match(output, /\[REDACTED\]/);
});

test('redactSecrets redacts signed url query parameters and presigned query strings', () => {
  const signedUrl =
    'https://bucket.s3.amazonaws.com/obj?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE&X-Amz-Signature=deadbeef&X-Amz-Security-Token=sectok';
  const output = redactSecrets(`fetch failed: ${signedUrl}`, []);
  assert.doesNotMatch(output, /deadbeef|AKIAEXAMPLE|sectok/);
  assert.match(output, /X-Amz-Signature=\[REDACTED\]/);
  assert.match(output, /X-Amz-Credential=\[REDACTED\]/);
  assert.equal(
    redactSecrets('https://host/presigned/abc?foo=bar&baz=qux', []),
    'https://host/presigned/abc?[REDACTED]',
  );
  const gcs = redactSecrets('https://storage.example.test/obj?GoogleAccessId=svc%40proj&sig=xyz&Expires=99', []);
  assert.doesNotMatch(gcs, /svc%40proj|xyz/);
  assert.match(gcs, /Expires=\[REDACTED\]/);
  const signedProviders = redactSecrets(
    'https://cdn.example.test/asset?X-Goog-Credential=googcred&X-Goog-Signature=googsig&AWSAccessKeyId=AKIAOLD&Key-Pair-Id=KPID1',
    [],
  );
  assert.doesNotMatch(signedProviders, /googcred|googsig|AKIAOLD|KPID1/);
  assert.match(signedProviders, /X-Goog-Signature=\[REDACTED\]/);
  assert.match(signedProviders, /X-Goog-Credential=\[REDACTED\]/);
  assert.match(signedProviders, /AWSAccessKeyId=\[REDACTED\]/);
});

test('resolvePipelineAndWorkflow rejects a workflow whose pipeline_id differs from pipeline.id', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value.includes('/pipeline/pipe-1')) {
      return { ok: true, json: async () => ({ id: 'pipe-1', number: 1 }) };
    }
    if (value.includes('/workflow/wf-1')) {
      return { ok: true, json: async () => ({ id: 'wf-1', pipeline_id: 'other-pipe' }) };
    }
    throw new Error(`unexpected url ${value}`);
  };
  await assert.rejects(
    () => resolvePipelineAndWorkflow({ pipeline: 'pipe-1', workflow: 'wf-1' }, 'token', process.cwd(), null),
    /does not belong to the supplied pipeline/,
  );
});

test('redactSecrets redacts quoted Authorization and multiword secret values fully', () => {
  assert.equal(redactSecrets('{"Authorization":"Basic dXNlcjpwYXNz"}', []), '{"Authorization":"[REDACTED]"}');
  assert.equal(redactSecrets('{"password":"two words secret"}', []), '{"password":"[REDACTED]"}');
  assert.equal(redactSecrets('password="multi word value"', []), 'password="[REDACTED]"');
  assert.equal(redactSecrets('Authorization: Basic dXNlcjpwYXNz', []), 'Authorization: [REDACTED]');
  assert.equal(redactSecrets('{"authorization": "Bearer abc def"}', []), '{"authorization": "[REDACTED]"}');
  assert.equal(redactSecrets("token='a b c'", []), "token='[REDACTED]'");
});

test('redactSecrets handles apostrophes and escaped quotes inside quoted values', () => {
  assert.equal(redactSecrets('{"password":"p\'ass word"}', []), '{"password":"[REDACTED]"}');
  assert.equal(redactSecrets('{"password":"p\\"ass word"}', []), '{"password":"[REDACTED]"}');
  assert.equal(redactSecrets('{"token":"a\'b\\"c"}', []), '{"token":"[REDACTED]"}');
  assert.equal(redactSecrets("password='don\\'t leak \"this\"'", []), "password='[REDACTED]'");
  assert.equal(redactSecrets('"password": \'first second\'', []), '"password": \'[REDACTED]\'');
  assert.equal(redactSecrets('\'password\': "first second"', []), '\'password\': "[REDACTED]"');
});

test('fetchWorkflowsForPipeline follows next_page_token', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    if (requested.length === 1) {
      return { ok: true, json: async () => ({ items: [{ id: 'w1' }], next_page_token: 'page-2' }) };
    }
    return { ok: true, json: async () => ({ items: [{ id: 'w2' }], next_page_token: null }) };
  };
  const workflows = await fetchWorkflowsForPipeline('pipe-1', 'token');
  assert.deepEqual(
    workflows.map((workflow) => workflow.id),
    ['w1', 'w2'],
  );
  assert.match(requested[1], /page-token=page-2/);
});

test('fetchJobDetail validates project slug and positive integer job number', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  await assert.rejects(() => fetchJobDetail('only-two/parts', 1, 'token'), /Invalid CircleCI project slug/);
  await assert.rejects(() => fetchJobDetail('circleci/org/repo', 0, 'token'), /Invalid CircleCI job number/);
  await assert.rejects(() => fetchJobDetail('circleci/org/repo', 1.5, 'token'), /Invalid CircleCI job number/);
  let requested = '';
  globalThis.fetch = async (url) => {
    requested = String(url);
    return { ok: true, json: async () => ({ id: 7 }) };
  };
  const detail = await fetchJobDetail('circleci/org/repo', 7, 'token');
  assert.equal(detail.id, 7);
  assert.match(requested, /\/api\/v1\.1\/project\/circleci\/org\/repo\/7$/);
});

test('evidence command rejects an unknown workflow name before formatting', async (t) => {
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.CIRCLE_TOKEN;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.CIRCLE_TOKEN;
    else process.env.CIRCLE_TOKEN = originalToken;
  });
  process.env.CIRCLE_TOKEN = 'test-token';
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value.includes('/workflow/wf-1/job')) {
      return { ok: true, json: async () => ({ items: [] }) };
    }
    if (value.includes('/workflow/wf-1')) {
      return { ok: true, json: async () => ({ id: 'wf-1', pipeline_id: 'pipe-1', name: 'unknown-workflow', status: 'success' }) };
    }
    if (value.includes('/pipeline/pipe-1/config')) {
      return { ok: true, json: async () => ({}) };
    }
    if (value.includes('/pipeline/pipe-1')) {
      return { ok: true, json: async () => ({ id: 'pipe-1', number: 1, project_slug: 'gh/o/r', vcs: { revision: 'a'.repeat(40), branch: 'main' } }) };
    }
    throw new Error(`unexpected url ${value}`);
  };
  await assert.rejects(
    () => main(['evidence', '--pipeline', 'pipe-1', '--workflow', 'wf-1'], { env: process.env }),
    /Unknown CircleCI workflow|no required job set/,
  );
});
