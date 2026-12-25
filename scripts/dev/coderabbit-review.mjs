#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const CLI = 'coderabbit';
const DEFAULT_BASE = 'origin/develop';
const REVIEW_TIMEOUT_MS = 45 * 60_000;
const COMMAND_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const PASSED_ENVIRONMENT = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'TMP', 'TEMP',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'PATHEXT', 'COMSPEC',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS',
];

const USAGE = [
  'Usage: pnpm review:coderabbit [--check] [--base <ref>]',
  '',
  'Sends the committed changes since the base to CodeRabbit and prints one JSON report.',
  '--check  only report whether a free review is available; sends no code',
  `--base   compare with another ref (default ${DEFAULT_BASE}); fetch it first`,
  '',
  'Exit codes: 0 completed or nothing to review, 2 no usable result. Exit 2 never blocks a change.',
].join('\n');

export function parseArgs(argv) {
  const options = { check: false, base: DEFAULT_BASE };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--check') options.check = true;
    else if (argv[index] === '--base' && argv[index + 1] && !argv[index + 1].startsWith('-')) options.base = argv[index += 1];
    else throw new Error(USAGE);
  }
  return options;
}

export function parseEvents(text) {
  return String(text ?? '').split(/\r?\n/).flatMap((line) => {
    try {
      const event = JSON.parse(line);
      return event && typeof event === 'object' ? [event] : [];
    } catch { return []; }
  });
}

export function freeReviewDecision(events) {
  if (events.some((event) => event.type === 'action_required' && event.action === 'authenticate')) {
    return { allowed: false, status: 'NOT_AUTHENTICATED', reason: 'a person must run: coderabbit auth login' };
  }
  const usage = events.find((event) => event.type === 'status' && event.phase === 'usage');
  const billing = usage?.billingPeriod;
  const included = usage?.includedReviews;
  if (billing?.state !== 'available' || included?.state !== 'available' || !Number.isFinite(included.remaining)) {
    return { allowed: false, status: 'QUOTA_UNKNOWN', reason: 'the free allowance could not be confirmed, so no review was started' };
  }
  const prepaid = usage.reviewCredits?.prepaid;
  const canCharge = !['inactive', 'not_available'].includes(billing.usageBillingStatus)
    || billing.spendCents > 0
    || (prepaid?.state === 'available' && (prepaid.enrolled === true || prepaid.reviewAvailableCents > 0));
  if (canCharge) {
    return { allowed: false, status: 'PAID_BILLING', reason: 'this CodeRabbit organization can be charged for reviews, so no review was started' };
  }
  const quota = { remaining: Math.max(0, included.remaining), limit: included.limit ?? null, nextAvailableInMs: included.nextAvailableInMs ?? null };
  if (quota.remaining === 0) {
    return { allowed: false, status: 'QUOTA_EXHAUSTED', reason: 'no free review is left; do not retry in a loop', quota };
  }
  return { allowed: true, status: 'AVAILABLE', reason: null, quota };
}

export function summarizeReview(events, exitCode) {
  const findings = events.filter((event) => event.type === 'finding').map((event) => ({
    severity: event.severity ?? null,
    file: event.fileName ?? null,
    startLine: event.startLine ?? null,
    endLine: event.endLine ?? null,
    title: event.title ?? null,
    detail: event.codegenInstructions || event.comment || null,
  }));
  const complete = events.findLast((event) => event.type === 'complete');
  const problem = events.findLast((event) => event.type === 'error' || event.type === 'action_required');
  if (complete?.status === 'review_skipped') return { status: 'NOTHING_TO_REVIEW', reason: complete.message ?? null, findings };
  const incomplete = exitCode !== 0 || !complete || complete.outcome === 'failed' || complete.unreviewedFileCount > 0;
  return {
    status: incomplete ? 'INCOMPLETE' : 'COMPLETED',
    reason: incomplete
      ? problem?.message ?? problem?.status ?? complete?.message ?? `the CodeRabbit CLI ended without a complete result (exit ${exitCode ?? 'timeout'})`
      : null,
    findings,
    unreviewedFiles: complete?.unreviewedFileCount ?? null,
    reused: complete?.reused === true,
    usageCost: complete?.usageCost ?? null,
  };
}

function childEnvironment(env) {
  return Object.fromEntries(PASSED_ENVIRONMENT.filter((name) => env[name] !== undefined).map((name) => [name, env[name]]));
}

export function runReview(argv, { runner = spawnSync, env = process.env } = {}) {
  const { check, base } = parseArgs(argv);
  const run = (command, args, timeout = COMMAND_TIMEOUT_MS) => runner(command, args, {
    encoding: 'utf8', env: childEnvironment(env), timeout, maxBuffer: MAX_OUTPUT_BYTES, shell: false,
  });
  const git = (...args) => {
    const result = run('git', args);
    return result.status === 0 ? result.stdout.trim() : null;
  };
  const stop = (status, reason, extra = {}) => ({ exitCode: 2, report: { tool: 'coderabbit', status, reason, ...extra } });

  const version = run(CLI, ['--version']);
  if (version.error || version.status !== 0) return stop('NOT_INSTALLED', 'see docs/agents/testing.md#optional-coderabbit-review');

  const decision = freeReviewDecision(parseEvents(run(CLI, ['usage', '--agent']).stdout));
  const cli = version.stdout.trim();
  if (!decision.allowed) return stop(decision.status, decision.reason, { cli, quota: decision.quota ?? null });
  if (check) return { exitCode: 0, report: { tool: 'coderabbit', status: decision.status, cli, quota: decision.quota } };

  const head = git('rev-parse', '--verify', 'HEAD');
  const baseCommit = git('merge-base', base, 'HEAD');
  if (!head || !baseCommit) return stop('BASE_NOT_FOUND', `cannot find the merge base of ${base} and HEAD; fetch the target branch first`, { cli });
  const uncommitted = Boolean(git('status', '--porcelain'));

  const review = run(CLI, ['review', '--agent', '--committed', '--fresh', '--base-commit', baseCommit], REVIEW_TIMEOUT_MS);
  const summary = summarizeReview(parseEvents(review.stdout), review.status);
  const headMoved = git('rev-parse', '--verify', 'HEAD') !== head;
  const status = headMoved ? 'STALE' : summary.status;
  return {
    exitCode: ['COMPLETED', 'NOTHING_TO_REVIEW'].includes(status) ? 0 : 2,
    report: {
      tool: 'coderabbit',
      ...summary,
      status,
      reason: headMoved ? 'HEAD changed while the review was running' : summary.reason,
      cli,
      base,
      baseCommit,
      head,
      uncommittedChangesNotReviewed: uncommitted,
      quota: decision.quota,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { exitCode, report } = runReview(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = exitCode;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
