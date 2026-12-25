import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runReview } from './coderabbit-review.mjs';

const API_KEY = 'cr_test_do_not_pass';
const noCredits = { state: 'unavailable', reason: 'not_available' };
const freeUsage = {
  type: 'status', phase: 'usage', status: 'partial', organization: 'gym',
  includedReviews: { state: 'available', repository: 'gym/app', remaining: 1, limit: 3, rollingWindowMs: 3600000, fullCapacityInMs: 0 },
  billingPeriod: { state: 'available', scope: 'user', usageBillingStatus: 'inactive', user: 'dev', reviewsCount: 0 },
  reviewCredits: { prepaid: noCredits, legacyCli: noCredits },
};
const finding = { type: 'finding', severity: 'major', fileName: 'a.txt', startLine: 1, endLine: 1, title: 'Issue', codegenInstructions: 'Fix it', comment: 'Why' };
const context = { type: 'review_context', reviewType: 'committed', baseCommit: 'BASE' };
const complete = { type: 'complete', status: 'review_completed', findings: 1, outcome: 'completed' };

const usageWith = (overrides) => ({ ...freeUsage, ...overrides });
const billingWith = (overrides) => usageWith({ billingPeriod: { ...freeUsage.billingPeriod, ...overrides } });
const includedWith = (overrides) => usageWith({ includedReviews: { ...freeUsage.includedReviews, ...overrides } });
const lines = (events) => events.map((event) => typeof event === 'string' ? event : JSON.stringify(event)).join('\n');

function workspace(t, { usage = [freeUsage], usageExit = 0, review = [context, finding, complete], reviewExit = 0, afterReview = '', change = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'coderabbit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: directory, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'topic');
  writeFileSync(join(directory, '.gitignore'), 'cli/\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/develop', base);
  if (change) {
    writeFileSync(join(directory, 'a.txt'), 'changed\n');
    git('add', '.');
    git('commit', '-q', '-m', 'change');
  }
  const cli = mkdtempSync(join(tmpdir(), 'coderabbit-cli-'));
  t.after(() => rmSync(cli, { recursive: true, force: true }));
  writeFileSync(join(cli, 'usage.out'), `${lines(usage)}\n`);
  writeFileSync(join(cli, 'review.out'), `${lines(review).replaceAll('BASE', base)}\n`);
  writeFileSync(join(cli, 'coderabbit'), `#!/bin/sh
echo "$* key=\${CODERABBIT_API_KEY:-none}" >> '${cli}/calls'
case "$1" in
  --version) echo 1.2.3 ;;
  usage) cat '${cli}/usage.out'; exit ${usageExit} ;;
  review) cat '${cli}/review.out'; ${afterReview || ':'}; exit ${reviewExit} ;;
esac
`, { mode: 0o755 });
  const previous = process.cwd();
  const run = (argv = []) => {
    process.chdir(directory);
    try { return runReview(argv, { env: { ...process.env, PATH: `${cli}${delimiter}${process.env.PATH}`, CODERABBIT_API_KEY: API_KEY } }); }
    finally { process.chdir(previous); }
  };
  const calls = () => existsSync(join(cli, 'calls')) ? readFileSync(join(cli, 'calls'), 'utf8').trim().split('\n') : [];
  return { run, calls, base, head: git('rev-parse', 'HEAD'), reviews: () => calls().filter((call) => call.startsWith('review')) };
}

test('a confirmed free allowance runs one committed review without paid options or an API key', (t) => {
  const free = {
    'free member without credits': [freeUsage],
    'organization without a subscription': [usageWith({ billingPeriod: { state: 'available', scope: 'organization', usageBillingStatus: 'not_available' } })],
    'readable empty balances': [usageWith({ status: 'complete', reviewCredits: {
      prepaid: { state: 'available', scope: 'subscription', reviewAvailableCents: 0, enrolled: false },
      legacyCli: { state: 'available', scope: 'subscription', balanceCents: 0 },
    } })],
  };
  for (const [name, usage] of Object.entries(free)) {
    const space = workspace(t, { usage });
    const { exitCode, report } = space.run();
    assert.equal(exitCode, 0, name);
    assert.equal(report.status, 'COMPLETED', name);
    assert.equal(report.head, space.head);
    assert.deepEqual(report.findings.map(({ severity, file, detail }) => [severity, file, detail]), [['major', 'a.txt', 'Fix it']]);
    assert.deepEqual(space.reviews(), [`review --agent --committed --fresh --base-commit ${space.base} key=none`], name);
    assert.ok(space.calls().every((call) => !call.includes(API_KEY) && !call.includes('--use-credits')));
  }
});

test('no review starts unless one clean usage answer proves it is free', (t) => {
  const available = (field, value, extra) => ({ state: 'available', scope: 'subscription', [field]: value, ...extra });
  const error = { type: 'error', errorType: 'unknown', message: 'failed' };
  const refused = [
    ['usage exits 1 after a free answer', { usageExit: 1 }, 'QUOTA_UNKNOWN'],
    ['usage exits 1 with a later error', { usage: [freeUsage, error], usageExit: 1 }, 'QUOTA_UNKNOWN'],
    ['error event with exit 0', { usage: [freeUsage, error] }, 'QUOTA_UNKNOWN'],
    ['two conflicting answers', { usage: [freeUsage, billingWith({ usageBillingStatus: 'active' })] }, 'QUOTA_UNKNOWN'],
    ['truncated output', { usage: [freeUsage, '{"type":'] }, 'QUOTA_UNKNOWN'],
    ['no output', { usage: [] }, 'QUOTA_UNKNOWN'],
    ['unavailable usage', { usage: [usageWith({ status: 'unavailable' })] }, 'QUOTA_UNKNOWN'],
    ['billing unavailable', { usage: [usageWith({ billingPeriod: { state: 'unavailable', reason: 'api_key' } })] }, 'QUOTA_UNKNOWN'],
    ['unknown billing status', { usage: [billingWith({ usageBillingStatus: 'other' })] }, 'QUOTA_UNKNOWN'],
    ['malformed spend', { usage: [billingWith({ spendCents: '5' })] }, 'QUOTA_UNKNOWN'],
    ['credits missing', { usage: [usageWith({ reviewCredits: undefined })] }, 'QUOTA_UNKNOWN'],
    ['credits hidden from this member', { usage: [usageWith({ reviewCredits: { prepaid: { state: 'unavailable', reason: 'forbidden' }, legacyCli: noCredits } })] }, 'QUOTA_UNKNOWN'],
    ['allowance unreadable', { usage: [usageWith({ includedReviews: { state: 'unavailable', reason: 'lookup_failed' } })] }, 'QUOTA_UNKNOWN'],
    ['allowance not a count', { usage: [includedWith({ remaining: '1' })] }, 'QUOTA_UNKNOWN'],
    ['more left than the limit', { usage: [includedWith({ remaining: 9 })] }, 'QUOTA_UNKNOWN'],
    ['allowance used up', { usage: [includedWith({ remaining: 0, nextAvailableInMs: 60000 })] }, 'QUOTA_EXHAUSTED'],
    ['usage billing active', { usage: [billingWith({ usageBillingStatus: 'active' })] }, 'PAID_BILLING'],
    ['active spending cap', { usage: [billingWith({ reviewSpendingCap: { scope: 'subscription', limitCents: null, isActive: true } })] }, 'PAID_BILLING'],
    ['money already spent', { usage: [billingWith({ spendCents: 100 })] }, 'PAID_BILLING'],
    ['prepaid credits', { usage: [usageWith({ reviewCredits: { prepaid: available('reviewAvailableCents', 500), legacyCli: noCredits } })] }, 'PAID_BILLING'],
    ['prepaid enrolment', { usage: [usageWith({ reviewCredits: { prepaid: available('reviewAvailableCents', 0, { enrolled: true }), legacyCli: noCredits } })] }, 'PAID_BILLING'],
    ['old CLI credits', { usage: [usageWith({ reviewCredits: { prepaid: noCredits, legacyCli: available('balanceCents', 500) } })] }, 'PAID_BILLING'],
    ['signed out', { usage: [{ type: 'action_required', phase: 'usage', action: 'authenticate' }], usageExit: 1 }, 'NOT_AUTHENTICATED'],
  ];
  for (const [name, options, status] of refused) {
    const space = workspace(t, options);
    const { exitCode, report } = space.run();
    assert.equal(report.status, status, name);
    assert.equal(exitCode, 2, name);
    assert.deepEqual(space.reviews(), [], name);
  }
});

test('only a documented successful completion counts as a completed review', (t) => {
  const completion = (overrides) => [context, finding, { ...complete, ...overrides }];
  const cases = [
    ['no outcome field', { review: completion({ outcome: undefined }) }, 'COMPLETED'],
    ['warnings with every file reviewed', { review: completion({ outcome: 'completed_with_warnings', message: 'slow' }) }, 'COMPLETED'],
    ['unverified findings are counted apart', { review: [context, { ...finding, verificationUnavailable: true }, { ...complete, findings: 0, unverifiedFindings: 1 }] }, 'COMPLETED'],
    ['heartbeat after completion', { review: [...completion({}), { type: 'heartbeat' }] }, 'COMPLETED'],
    ['partial outcome', { review: completion({ outcome: 'partial' }) }, 'INCOMPLETE'],
    ['failed outcome', { review: completion({ outcome: 'failed' }) }, 'INCOMPLETE'],
    ['unknown completion status', { review: completion({ status: 'done' }) }, 'INCOMPLETE'],
    ['missed files', { review: completion({ unreviewedFileCount: 2 }) }, 'INCOMPLETE'],
    ['named missed files', { review: completion({ unreviewedFiles: [{ filename: 'b.txt' }] }) }, 'INCOMPLETE'],
    ['lost findings', { review: completion({ findings: 3 }) }, 'INCOMPLETE'],
    ['nonzero exit', { reviewExit: 1 }, 'INCOMPLETE'],
    ['error event with exit 0', { review: [context, { type: 'error', errorType: 'rate_limit', message: 'limit' }, { ...complete, findings: 0 }] }, 'INCOMPLETE'],
    ['charge confirmation requested', { review: [context, { type: 'action_required', status: 'awaiting_confirmation' }] }, 'INCOMPLETE'],
    ['no completion', { review: [context, finding] }, 'INCOMPLETE'],
    ['two completions', { review: [...completion({}), complete] }, 'INCOMPLETE'],
    ['truncated stream', { review: [...completion({}), '{"type"'] }, 'INCOMPLETE'],
    ['other comparison', { review: [{ ...context, baseCommit: 'f'.repeat(40) }, finding, complete] }, 'INCOMPLETE'],
    ['skipped although files changed', { review: [context, { type: 'complete', status: 'review_skipped', findings: 0 }] }, 'INCOMPLETE'],
    ['skipped with exit 1', { review: [context, { type: 'complete', status: 'review_skipped', findings: 0 }], reviewExit: 1 }, 'INCOMPLETE'],
  ];
  for (const [name, options, status] of cases) {
    const { exitCode, report } = workspace(t, options).run();
    assert.equal(report.status, status, name);
    assert.equal(exitCode, status === 'COMPLETED' ? 0 : 2, name);
    assert.equal(report.reason === null, status === 'COMPLETED', name);
  }
});

test('a branch without committed changes needs no allowance and no review', (t) => {
  const space = workspace(t, { change: false });
  const { exitCode, report } = space.run();
  assert.equal(exitCode, 0);
  assert.equal(report.status, 'NOTHING_TO_REVIEW');
  assert.deepEqual(space.calls(), ['--version key=none']);
});

test('a result is stale when HEAD moves during the review', (t) => {
  const space = workspace(t, { afterReview: 'git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m later' });
  const { exitCode, report } = space.run();
  assert.equal(exitCode, 2);
  assert.equal(report.status, 'STALE');
});

test('the check option and a missing CLI never start a review', (t) => {
  const space = workspace(t);
  assert.deepEqual([space.run(['--check'])].map(({ exitCode, report }) => [exitCode, report.status]), [[0, 'AVAILABLE']]);
  assert.deepEqual(space.reviews(), []);
  const missing = runReview([], { env: { PATH: tmpdir() } });
  assert.deepEqual([missing.exitCode, missing.report.status], [2, 'NOT_INSTALLED']);
});
