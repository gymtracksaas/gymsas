import { isDeepStrictEqual } from 'node:util';
import { relative, resolve } from 'node:path';

export const PROOF_SCREENSHOT_PREFIX = 'proof:';

export function summarize(report) {
  const tests = [];
  function visit(suite) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) tests.push({ ...test, title: spec.title, file: spec.file });
    }
    for (const child of suite.suites ?? []) visit(child);
  }
  for (const suite of report?.suites ?? []) visit(suite);
  return {
    selected: tests.length,
    passed: tests.filter(test => test.status === 'expected' && test.results?.some(result => result.status === 'passed')).length,
    skipped: tests.filter(test => test.results?.every(result => result.status === 'skipped')).length,
    failed: tests.filter(test => test.status === 'unexpected').length,
    harness: tests.filter(test => /member-lifecycle\.spec\.ts$/.test(test.file)).length,
    behavior: tests.filter(test => !/member-lifecycle\.spec\.ts$/.test(test.file)).length,
    durationMs: report?.stats?.duration,
    testDurationMs: tests.flatMap(test => test.results ?? []).reduce((sum, result) => sum + (result.duration ?? 0), 0),
    workerProcesses: new Set(tests.flatMap(test => test.results ?? []).map(result => result.workerIndex).filter(index => index !== undefined)).size,
    tests,
    errors: report?.errors ?? [],
  };
}

export function classifyProof(side, target, expectedError) {
  if (!side || side.cleanup !== 'passed' || side.discovered !== 1 || side.error || side.cleanupError || side.summary.selected !== 1 || side.summary.errors.length || side.summary.skipped) return 'setup';
  const test = side.summary.tests[0];
  if (test.results.length !== 1 || (test.expectedStatus && test.expectedStatus !== 'passed')) return 'setup';
  const reached = side.steps.some(step => step.title === target && step.category === 'test.step' && !step.error);
  if (test.results[0].status === 'passed' && test.status === 'expected' && side.exitCode === 0) return reached ? 'passed' : 'scenario';
  const errors = test.results[0].errors ?? [];
  const primaryError = test.results[0].error ?? errors[0];
  const assertions = side.steps.filter(step => step.category === 'expect' && step.error?.message && step.parents.includes(target) &&
    (!expectedError || step.error.message.includes(expectedError)) && primaryError?.message === step.error.message);
  const firstAssertion = side.steps.findIndex(step => assertions.includes(step));
  const byId = new Map(side.steps.filter(step => step.id !== undefined).map(step => [step.id, step]));
  function recoveredPollingAttempt(step) {
    if (step.category !== 'expect') return false;
    const seen = new Set();
    for (let parent = byId.get(step.parentId); parent && !seen.has(parent.id); parent = byId.get(parent.parentId)) {
      seen.add(parent.id);
      if (parent.category === 'expect' && !parent.error && side.steps.indexOf(parent) < firstAssertion) return true;
    }
    return false;
  }
  if (firstAssertion >= 0 && side.steps.slice(0, firstAssertion).some(step => step.error && !recoveredPollingAttempt(step))) return 'scenario';
  if (test.results[0].status === 'failed' && test.status === 'unexpected' && side.exitCode !== 0 && assertions.some(step =>
    step.error?.message && (!expectedError || step.error.message.includes(expectedError)) && errors.length === 1 && primaryError?.message === step.error.message)) return 'assertion';
  return 'scenario';
}

export function assertProofSources(name, attempts, baseTestSource) {
  const latest = attempts.at(-1);
  if (!latest.source || !latest.testSource) throw new Error(`${name} attempt ${latest.attempt} is missing source identity.`);
  for (const key of ['source', 'testSource']) {
    if (!isDeepStrictEqual(latest[key], attempts[0][key])) throw new Error(`${name} ${key} changed between attempts.`);
  }
  if (name === 'head' && !isDeepStrictEqual(latest.testSource, baseTestSource)) throw new Error('testSource changed between base and head.');
}

export function proofExit(base, head) {
  if ([base, head].includes('setup')) return 2;
  if ([base, head].includes('scenario')) return 3;
  return base === 'assertion' && head === 'passed' ? 0 : 1;
}

export function completeJourney(summary, discovered) {
  return Boolean(summary && discovered > 0 && summary.selected === discovered && summary.passed === discovered && summary.failed === 0 && summary.skipped === 0 && summary.errors.length === 0);
}

export function failedJourneyExit(code) {
  return Number.isInteger(code) && code > 0 ? code : 1;
}

export function assertJourneyCleanup(jsonl, options = {}) {
  const { runnerPid, requireWorker = false } = options;
  const acquired = new Map();
  const released = new Set();
  const workers = new Set();
  const counts = {};
  for (const row of jsonl.trim().split('\n')) {
    const event = JSON.parse(row);
    if (event.event === 'acquire') {
      if (!event.id || !event.resource || acquired.has(event.id)) throw new Error('Invalid journey resource acquisition.');
      acquired.set(event.id, event);
    }
    if (event.event !== 'cleanup') continue;
    if (event.status !== 'passed') throw new Error(`Journey cleanup failed for ${event.resource}.`);
    const start = acquired.get(event.id);
    if (!start || released.has(event.id) || start.resource !== event.resource || start.worker !== event.worker) {
      throw new Error('Journey cleanup has no matching resource acquisition.');
    }
    released.add(event.id);
    workers.add(event.worker);
    counts[event.resource] = (counts[event.resource] ?? 0) + 1;
  }
  if (!acquired.size || released.size !== acquired.size) throw new Error('Journey cleanup evidence is incomplete.');
  if (requireWorker && ![...workers].some(worker => worker !== runnerPid)) {
    throw new Error('Journey worker cleanup evidence is missing.');
  }
  return counts;
}

export function assertJourneySelection(report, files) {
  const passed = new Set(summarize(report).tests.filter(test => test.status === 'expected' && test.results?.some(result => result.status === 'passed')).map(test => resolve(report.config.rootDir, test.file)));
  const missing = files.filter(file => !passed.has(resolve(file)));
  if (missing.length) throw new Error(`No test cases passed in selected file(s): ${missing.join(', ')}`);
}

export function pairProofScreenshots(baseAttempts = [], headAttempts = [], proofRoot = '') {
  const entries = new Map();
  const normalizePath = value => (proofRoot ? relative(proofRoot, value) : value).replaceAll('\\', '/');
  function index(sideName, attempts) {
    attempts.forEach((attemptEntry, idx) => {
      const attempt = Number.isInteger(attemptEntry?.attempt) ? attemptEntry.attempt : idx + 1;
      for (const attachment of attemptEntry?.attachments ?? []) {
        if (
          !attachment ||
          typeof attachment.name !== 'string' ||
          !attachment.name.startsWith(PROOF_SCREENSHOT_PREFIX) ||
          attachment.contentType !== 'image/png' ||
          typeof attachment.path !== 'string' ||
          !attachment.path.length ||
          (attachment.retry ?? 0) !== 0
        ) continue;
        const label = attachment.name.slice(PROOF_SCREENSHOT_PREFIX.length);
        const project = typeof attachment.project === 'string' ? attachment.project : '';
        const test = Array.isArray(attachment.test) ? attachment.test.map(String) : [];
        const key = JSON.stringify([attempt, project, test, label]);
        const current = entries.get(key) ?? { attempt, project, test, label, base: null, head: null };
        current[sideName] = normalizePath(attachment.path);
        entries.set(key, current);
      }
    });
  }
  index('base', baseAttempts);
  index('head', headAttempts);
  return [...entries.values()]
    .map(entry => ({
      ...entry,
      status: entry.base && entry.head ? 'paired' : entry.base ? 'missing-head' : 'missing-base',
    }))
    .sort((a, b) =>
      a.attempt - b.attempt ||
      a.project.localeCompare(b.project) ||
      a.test.join(' > ').localeCompare(b.test.join(' > ')) ||
      a.label.localeCompare(b.label),
    );
}

const knownShardWeights = {
  'screen-requests.spec.ts': 59,
  'member-import-requests.spec.ts': 12,
  'member-import.spec.ts': 8,
  'frontend-screens.spec.ts': 38,
  'cash-checkout.spec.ts': 36,
  'roles-staff.spec.ts': 28,
  'authenticated-interactions.spec.ts': 25,
  'member-list.spec.ts': 19,
  'admin-onboarding.spec.ts': 18,
  'session-scope.spec.ts': 19,
  'member-permissions.spec.ts': 17,
  'membership-journey.spec.ts': 15,
  'member-picker.spec.ts': 13,
  'plan-lifecycle.spec.ts': 12,
  'member-lifecycle.spec.ts': 12,
  'plan-permissions.spec.ts': 10,
  'membership-deadlines.spec.ts': 10,
  'owner-journey.spec.ts': 8,
  'membership-permissions.spec.ts': 7,
  'membership-recovery.spec.ts': 5,
  'membership-validity.spec.ts': 4,
  'site-management.spec.ts': 3,
  'validation-layers.spec.ts': 2,
  'member-rollout.spec.ts': 1,
  'theme.spec.ts': 1,
  'admin-directory.spec.ts': 1,
};

const playwrightValueOptions = new Set([
  '--config',
  '-c',
  '--project',
  '--workers',
  '-j',
  '--retries',
  '--timeout',
  '--global-timeout',
  '--max-failures',
  '-x',
  '--output',
  '--repeat-each',
]);

export function parseBalancedShardRequest(args, selectedFiles = []) {
  if (selectedFiles.length > 0) return null;
  let shard = null;
  const remainingArgs = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--shard' || arg.startsWith('--shard=')) {
      if (shard) throw new Error('Duplicate --shard argument.');
      const raw = arg === '--shard' ? args[++i] : arg.slice('--shard='.length);
      const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw ?? '');
      if (!match) throw new Error(`Invalid --shard value: ${raw ?? ''}`);
      const index = Number(match[1]);
      const total = Number(match[2]);
      if (index > total) throw new Error(`Shard index ${index} exceeds shard total ${total}.`);
      shard = { index, total };
      continue;
    }
    if (arg === '-g' || arg === '--grep' || arg === '--grep-invert' ||
        arg.startsWith('--grep=') || arg.startsWith('--grep-invert=')) {
      return null;
    }
    if (playwrightValueOptions.has(arg)) {
      remainingArgs.push(arg);
      if (i + 1 < args.length) remainingArgs.push(args[++i]);
      continue;
    }
    if (!arg.startsWith('-')) return null;
    remainingArgs.push(arg);
  }
  return shard ? { ...shard, remainingArgs } : null;
}

export function planBalancedShard(tests, shardIndex, shardTotal) {
  if (!Number.isInteger(shardIndex) || !Number.isInteger(shardTotal) || shardIndex < 1 || shardIndex > shardTotal) {
    throw new Error(`Invalid shard specification: ${shardIndex}/${shardTotal}`);
  }
  const counts = new Map();
  for (const test of tests) {
    if (typeof test?.file !== 'string' || !test.file.length) continue;
    const normalized = test.file.replaceAll('\\', '/');
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
  }
  const entries = [...counts.entries()]
    .map(([file, count]) => {
      const base = file.slice(file.lastIndexOf('/') + 1);
      return { file, count, weight: knownShardWeights[base] ?? count * 3 };
    })
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file));
  const smokeShard = shardTotal === 4 ? 3 : shardTotal === 2 ? 2 : 0;
  const buckets = Array.from({ length: shardTotal }, (_, idx) => ({
    shard: idx + 1,
    load: idx + 1 === smokeShard ? 28 : 0,
    files: [],
  }));
  for (const entry of entries) {
    buckets.sort((a, b) => a.load - b.load || a.shard - b.shard);
    buckets[0].load += entry.weight;
    buckets[0].files.push(entry.file);
  }
  const chosen = buckets.find(bucket => bucket.shard === shardIndex);
  const files = [...chosen.files].sort((a, b) => a.localeCompare(b));
  const patterns = files.map(file => '(?:^|/)' + file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
  return { files, patterns };
}
