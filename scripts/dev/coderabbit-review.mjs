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

function parseArgs(argv) {
  const options = { check: false, base: DEFAULT_BASE };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--check') options.check = true;
    else if (argv[index] === '--base' && argv[index + 1] && !argv[index + 1].startsWith('-')) options.base = argv[index += 1];
    else throw new Error(USAGE);
  }
  return options;
}

function parseEvents(text) {
  const events = [];
  let malformed = false;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (typeof event?.type === 'string') events.push(event);
      else malformed = true;
    } catch { malformed = true; }
  }
  return { events, malformed };
}

const isCount = (value) => Number.isInteger(value) && value >= 0;
const exitedCleanly = (result) => !result.error && !result.signal && result.status === 0;

function billingEvidence(usage) {
  const { billingPeriod: billing, reviewCredits: credits } = usage;
  const balances = [[credits?.prepaid, 'reviewAvailableCents'], [credits?.legacyCli, 'balanceCents']];
  if (billing?.state !== 'available' || !['active', 'inactive', 'not_available'].includes(billing.usageBillingStatus)) return 'unknown';
  if (billing.usageBillingStatus === 'active' || billing.reviewSpendingCap?.isActive === true || (isCount(billing.spendCents) && billing.spendCents > 0)) return 'paid';
  if (billing.spendCents !== undefined && billing.spendCents !== 0) return 'unknown';
  if (balances.some(([balance, field]) => balance?.state === 'available' && (balance[field] > 0 || balance.enrolled === true))) return 'paid';
  const settled = balances.every(([balance, field]) => (balance?.state === 'available' && balance[field] === 0)
    || (balance?.state === 'unavailable' && balance.reason === 'not_available'));
  return settled ? 'free' : 'unknown';
}

function freeReviewDecision(result) {
  const { events, malformed } = parseEvents(result.stdout);
  if (events.some((event) => event.type === 'action_required' && event.action === 'authenticate')) {
    return { allowed: false, status: 'NOT_AUTHENTICATED', reason: 'a person must run: coderabbit auth login' };
  }
  const unknown = { allowed: false, status: 'QUOTA_UNKNOWN', reason: 'the free allowance could not be confirmed, so no review was started' };
  const [usage] = events;
  if (!exitedCleanly(result) || malformed || events.length !== 1) return unknown;
  if (usage.type !== 'status' || usage.phase !== 'usage' || !['complete', 'partial'].includes(usage.status)) return unknown;
  const billing = billingEvidence(usage);
  if (billing === 'paid') {
    return { allowed: false, status: 'PAID_BILLING', reason: 'this CodeRabbit organization can be charged for reviews, so no review was started' };
  }
  const included = usage.includedReviews;
  if (billing !== 'free' || included?.state !== 'available' || !isCount(included.remaining) || !isCount(included.limit)
    || included.remaining > included.limit) return unknown;
  const quota = { remaining: included.remaining, limit: included.limit, nextAvailableInMs: included.nextAvailableInMs ?? null };
  if (quota.remaining === 0) {
    return { allowed: false, status: 'QUOTA_EXHAUSTED', reason: 'no free review is left; do not retry in a loop', quota };
  }
  return { allowed: true, status: 'AVAILABLE', reason: null, quota };
}

function incompleteReason(result, { events, malformed }, findings, baseCommit) {
  const problem = events.find((event) => event.type === 'error' || event.type === 'action_required');
  if (problem) return problem.message ?? problem.status ?? `the CodeRabbit CLI reported ${problem.type}`;
  if (!exitedCleanly(result)) return `the CodeRabbit CLI failed (${result.error?.code ?? result.signal ?? `exit ${result.status}`})`;
  if (malformed) return 'the CodeRabbit CLI printed output that is not a review event';
  const completions = events.filter((event) => event.type === 'complete');
  if (completions.length !== 1 || events.findLast((event) => event.type !== 'heartbeat') !== completions[0]) return 'the review did not end with exactly one completion event';
  const [complete] = completions;
  if (complete.status === 'review_skipped') return 'CodeRabbit skipped the review although the branch has committed changes';
  if (complete.status !== 'review_completed') return `unknown completion status ${complete.status}`;
  if (![undefined, 'completed', 'completed_with_warnings'].includes(complete.outcome)) return complete.message ?? `the review outcome is ${complete.outcome}`;
  if (![undefined, 0].includes(complete.unreviewedFileCount) || (complete.unreviewedFiles ?? []).length > 0) return 'CodeRabbit did not review every file';
  if (!isCount(complete.findings) || complete.findings + (complete.unverifiedFindings ?? 0) !== findings.length) return 'the number of findings does not match the completion event';
  const contexts = events.filter((event) => event.type === 'review_context');
  if (contexts.length === 0 || contexts.some((context) => context.reviewType !== 'committed' || context.baseCommit !== baseCommit)) return 'CodeRabbit reviewed another comparison';
  return null;
}

function summarizeReview(result, baseCommit) {
  const parsed = parseEvents(result.stdout);
  const findings = parsed.events.filter((event) => event.type === 'finding').map((event) => ({
    severity: event.severity ?? null,
    file: event.fileName ?? null,
    startLine: event.startLine ?? null,
    endLine: event.endLine ?? null,
    title: event.title ?? null,
    detail: event.codegenInstructions || event.comment || null,
    unverified: event.verificationUnavailable === true,
  }));
  const complete = parsed.events.findLast((event) => event.type === 'complete');
  const problem = incompleteReason(result, parsed, findings, baseCommit);
  return {
    status: problem ? 'INCOMPLETE' : 'COMPLETED',
    reason: problem,
    warnings: complete?.outcome === 'completed_with_warnings' ? complete.message ?? 'completed with warnings' : null,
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
    return exitedCleanly(result) ? result.stdout.trim() : null;
  };
  const stop = (status, reason, extra = {}) => ({ exitCode: 2, report: { tool: 'coderabbit', status, reason, ...extra } });

  const version = run(CLI, ['--version']);
  if (!exitedCleanly(version)) return stop('NOT_INSTALLED', 'see docs/agents/testing.md#optional-coderabbit-review');

  const cli = version.stdout.trim();
  const checkAllowance = () => freeReviewDecision(run(CLI, ['usage', '--agent']));
  const refuse = (decision) => stop(decision.status, decision.reason, { cli, quota: decision.quota ?? null });
  if (check) {
    const decision = checkAllowance();
    return decision.allowed ? { exitCode: 0, report: { tool: 'coderabbit', status: decision.status, cli, quota: decision.quota } } : refuse(decision);
  }

  const head = git('rev-parse', '--verify', 'HEAD');
  const baseCommit = git('merge-base', base, 'HEAD');
  if (!head || !baseCommit) return stop('BASE_NOT_FOUND', `cannot find the merge base of ${base} and HEAD; fetch the target branch first`, { cli });
  const changedFiles = git('diff', '--no-ext-diff', '--name-only', baseCommit, head);
  const workingTree = git('status', '--porcelain');
  if (changedFiles === null || workingTree === null) return stop('GIT_FAILED', 'Git could not read the committed changes or the working tree', { cli });
  const comparison = { cli, base, baseCommit, head, uncommittedChangesNotReviewed: workingTree !== '' };
  if (changedFiles === '') {
    return { exitCode: 0, report: { tool: 'coderabbit', status: 'NOTHING_TO_REVIEW', reason: 'no committed changes since the base', findings: [], ...comparison } };
  }

  const decision = checkAllowance();
  if (!decision.allowed) return refuse(decision);
  const review = run(CLI, ['review', '--agent', '--committed', '--fresh', '--base-commit', baseCommit], REVIEW_TIMEOUT_MS);
  const summary = summarizeReview(review, baseCommit);
  const headMoved = git('rev-parse', '--verify', 'HEAD') !== head;
  const status = headMoved ? 'STALE' : summary.status;
  return {
    exitCode: status === 'COMPLETED' ? 0 : 2,
    report: {
      tool: 'coderabbit',
      ...summary,
      status,
      reason: headMoved ? 'HEAD changed while the review was running' : summary.reason,
      ...comparison,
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
