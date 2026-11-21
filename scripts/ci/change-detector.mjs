import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const VALIDATION_JOBS = Object.freeze([
  'web-validation',
  'api-unit-validation',
  'api-e2e-validation',
  'delivery-validation',
  'database-validation',
  'member-browser-validation',
]);

const PROTECTED_BRANCHES = new Set(['develop', 'main']);
const root = resolve(import.meta.dirname, '../..');
const usage = `node scripts/ci/change-detector.mjs [--base origin/develop] [--branch <name>] [--json]
Shadow-mode change detector. Classifies the whole MR diff (merge-base..HEAD) into a full or
selective validation plan. It always falls back to full validation and never skips a job
without a recorded reason.`;

const fullModeRules = [
  [/^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/, 'root manifest or lockfile'],
  [/(?:^|\/)package\.json$/, 'package manifest'],
  [/^\.circleci\//, 'CircleCI configuration'],
  [/^playwright\.config\.[cm]?[jt]s$/, 'Playwright configuration'],
  [/(?:^|\/)tsconfig[^/]*\.json$/, 'TypeScript configuration'],
  [/^supabase\//, 'SQL or migration path'],
  [/^docs\/customer-domain-api-contract\.yaml$/, 'customer domain API contract'],
  [/^docs\/payment-periods/, 'payment period contract'],
  [/^scripts\/(?:db|ci|delivery|qa)\//, 'validation, delivery or database script'],
  [/^docker\//, 'container definition'],
];

const sensitivePathPattern = /(?:^|[/._-])(?:auth|authn|authz|authorization|permission|permissions|rbac|security|secret|secrets|session|sessions|identity|grants?|rls|credentials?|csrf|migrations?|sql|database|db|supabase)(?:[/._-]|$)/i;
const proseDocPattern = /^docs\/(?:[^/]+\/)*[^/]+\.md$/;
const rootDocPattern = /^(?:README|AGENTS|REVIEW|CONTEXT)\.md$/;
const apiSourcePattern = /^apps\/api\/(?:src|test|test-support)\/.+\.(?:[cm]?[jt]sx?|json)$/;
const webSourcePrefix = 'apps/web/';

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeBranch(branch) {
  return nonEmptyString(branch) ? branch.trim().replace(/^refs\/heads\//, '') : '';
}

function normalizePaths(changedPaths) {
  if (!Array.isArray(changedPaths) || changedPaths.length === 0) return null;
  if (!changedPaths.every(path => nonEmptyString(path))) return null;
  return [...new Set(changedPaths.map(path => path.trim()))].sort();
}

function fullPlan({ branch, baseRef, mergeBase, headSha, changedPaths, reason }) {
  const reasons = { mode: reason };
  for (const job of VALIDATION_JOBS) reasons[job] = 'Full validation mode selects every validation job.';
  return {
    baseRef,
    mergeBase,
    headSha,
    branch,
    mode: 'full',
    changedPaths,
    selectedJobs: [...VALIDATION_JOBS],
    skippedJobs: [],
    reasons,
  };
}

function selectivePlan({ branch, baseRef, mergeBase, headSha, changedPaths, modeReason, selectedJobs, jobReasons }) {
  const skippedJobs = VALIDATION_JOBS.filter(job => !selectedJobs.includes(job));
  const reasons = { mode: modeReason, ...jobReasons };
  return {
    baseRef,
    mergeBase,
    headSha,
    branch,
    mode: 'selective',
    changedPaths,
    selectedJobs: [...selectedJobs],
    skippedJobs: [...skippedJobs],
    reasons,
  };
}

function docsPlan(input) {
  return selectivePlan({
    ...input,
    modeReason: 'Documentation-only change set on a non-protected branch; application validation adds no signal for prose changes.',
    selectedJobs: [],
    jobReasons: {
      'web-validation': 'Only prose documentation changed; no web application input changed.',
      'api-unit-validation': 'Only prose documentation changed; no API source or test input changed.',
      'api-e2e-validation': 'Only prose documentation changed; no API or HTTP surface input changed.',
      'delivery-validation': 'No delivery, evidence or CI configuration input changed.',
      'database-validation': 'No SQL, migration or database input changed.',
      'member-browser-validation': 'Only prose documentation changed; no browser journey input changed.',
    },
  });
}

function webPlan(input) {
  return selectivePlan({
    ...input,
    modeReason: 'Web-only change set on a non-protected branch without shared contracts, security or database inputs.',
    selectedJobs: ['web-validation', 'member-browser-validation'],
    jobReasons: {
      'web-validation': 'Changed paths are limited to apps/web/ application source.',
      'api-unit-validation': 'No apps/api/ source or test path changed.',
      'api-e2e-validation': 'No apps/api/ source or HTTP surface changed.',
      'delivery-validation': 'No delivery, evidence or CI configuration input changed.',
      'database-validation': 'No SQL, migration, database, auth or permission path changed.',
      'member-browser-validation': 'Web changes can alter rendered member journeys; browser validation stays required.',
    },
  });
}

function apiPlan(input) {
  return selectivePlan({
    ...input,
    modeReason: 'API-only change set on a non-protected branch without database, SQL, auth, permission or contract inputs.',
    selectedJobs: ['api-unit-validation', 'api-e2e-validation'],
    jobReasons: {
      'web-validation': 'No apps/web/ application source changed.',
      'api-unit-validation': 'Changed paths are limited to apps/api/ source and test files.',
      'api-e2e-validation': 'API changes can alter HTTP behavior; end-to-end API validation stays required.',
      'delivery-validation': 'No delivery, evidence or CI configuration input changed.',
      'database-validation': 'No SQL, migration, database, auth or permission path changed.',
      'member-browser-validation': 'No web source or browser journey input changed.',
    },
  });
}

function fullModeViolation(paths) {
  for (const path of paths) {
    for (const [pattern, description] of fullModeRules) {
      if (pattern.test(path)) return `Path "${path}" is a ${description}; full validation is required.`;
    }
    if (sensitivePathPattern.test(path)) return `Path "${path}" is inside a security, authorization, database or migration boundary; full validation is required.`;
  }
  return null;
}

export function classifyChanges({ branch, headSha, baseRef, mergeBase, changedPaths } = {}) {
  const normalizedBranch = normalizeBranch(branch);
  const paths = normalizePaths(changedPaths);
  const base = { branch: normalizedBranch, baseRef, mergeBase, headSha, changedPaths: paths ?? [] };

  if (!normalizedBranch || !nonEmptyString(headSha) || !nonEmptyString(baseRef) || !nonEmptyString(mergeBase) || !paths) {
    const missing = [
      ['branch', normalizedBranch],
      ['head SHA', nonEmptyString(headSha) ? headSha : ''],
      ['base ref', nonEmptyString(baseRef) ? baseRef : ''],
      ['merge base', nonEmptyString(mergeBase) ? mergeBase : ''],
      ['changed paths between merge base and head', paths ? 'present' : ''],
    ].filter(([, value]) => !value).map(([name]) => name);
    return fullPlan({ ...base, reason: `Missing ${missing.join(', ')}; full validation is required.` });
  }

  if (PROTECTED_BRANCHES.has(normalizedBranch)) {
    return fullPlan({ ...base, reason: `Protected branch "${normalizedBranch}" always runs full validation.` });
  }

  const violation = fullModeViolation(paths);
  if (violation) return fullPlan({ ...base, reason: violation });

  const codePaths = paths.filter(path => !rootDocPattern.test(path) && !proseDocPattern.test(path));
  if (codePaths.length === 0) return docsPlan(base);
  if (codePaths.every(path => path.startsWith(webSourcePrefix))) return webPlan(base);
  if (codePaths.every(path => apiSourcePattern.test(path))) return apiPlan(base);

  const unmatched = codePaths.find(path => !path.startsWith(webSourcePrefix)) ?? codePaths[0];
  return fullPlan({ ...base, reason: `Path "${unmatched}" is outside the allowlisted documentation, web and API scopes; full validation is required.` });
}

function assertPlanShape(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('Gate plan must be an object.');
  if (plan.mode !== 'full' && plan.mode !== 'selective') throw new Error(`Gate plan mode must be "full" or "selective", received ${JSON.stringify(plan.mode)}.`);
  if (!nonEmptyString(plan.headSha)) throw new Error('Gate plan must name the exact head SHA.');
  if (!Array.isArray(plan.changedPaths)) throw new Error('Gate plan must list changed paths.');
  if (!Array.isArray(plan.selectedJobs) || !Array.isArray(plan.skippedJobs)) throw new Error('Gate plan must list selected and skipped jobs.');
  if (!plan.reasons || typeof plan.reasons !== 'object' || Array.isArray(plan.reasons)) throw new Error('Gate plan must record per-job reasons.');

  const known = new Set(VALIDATION_JOBS);
  const selected = new Set(plan.selectedJobs);
  for (const job of [...plan.selectedJobs, ...plan.skippedJobs]) {
    if (!known.has(job)) throw new Error(`Gate plan contains unknown job "${job}".`);
  }
  if (selected.size !== plan.selectedJobs.length) throw new Error('Gate plan selects a job more than once.');
  if (new Set(plan.skippedJobs).size !== plan.skippedJobs.length) throw new Error('Gate plan skips a job more than once.');
  const skipped = new Set(plan.skippedJobs);
  for (const job of selected) {
    if (skipped.has(job)) throw new Error(`Gate plan both selects and skips "${job}".`);
  }
  for (const job of VALIDATION_JOBS) {
    if (!selected.has(job) && !skipped.has(job)) throw new Error(`Gate plan does not account for job "${job}".`);
  }

  if (plan.mode === 'full') {
    if (plan.skippedJobs.length) throw new Error(`Full validation mode cannot skip "${plan.skippedJobs[0]}".`);
    const missing = VALIDATION_JOBS.filter(job => !selected.has(job));
    if (missing.length) throw new Error(`Full validation mode is missing selected job "${missing[0]}".`);
  }
  if (plan.mode === 'selective') {
    for (const job of plan.skippedJobs) {
      if (!nonEmptyString(plan.reasons[job])) throw new Error(`Skipped job "${job}" has no explicit reason.`);
    }
  }
}

function readActualJobs(actualJobs) {
  if (actualJobs === undefined || actualJobs === null) return { entries: [], headSha: undefined };
  let entries;
  let headSha;
  if (Array.isArray(actualJobs)) {
    entries = actualJobs;
  } else if (typeof actualJobs === 'object' && Array.isArray(actualJobs.jobs)) {
    entries = actualJobs.jobs;
    headSha = actualJobs.headSha;
  } else {
    throw new Error('Actual jobs must be an array or an object with a jobs array.');
  }
  const names = new Set();
  const normalized = entries.map(entry => {
    if (typeof entry === 'string') {
      if (!nonEmptyString(entry)) throw new Error('Actual job names must be non-empty strings.');
      if (names.has(entry)) throw new Error(`Actual jobs contain "${entry}" more than once.`);
      names.add(entry);
      return { name: entry, status: 'success' };
    }
    if (!entry || typeof entry !== 'object' || !nonEmptyString(entry.name)) throw new Error('Actual job entries must be names or objects with a name.');
    const status = entry.status === undefined ? 'success' : entry.status;
    if (typeof status !== 'string' || !status) throw new Error(`Actual job "${entry.name}" must include a status.`);
    if (names.has(entry.name)) throw new Error(`Actual jobs contain "${entry.name}" more than once.`);
    names.add(entry.name);
    return { name: entry.name, status };
  });
  return { entries: normalized, headSha };
}

export function reconcileGatePlan(plan, actualJobs) {
  assertPlanShape(plan);
  const { entries, headSha } = readActualJobs(actualJobs);
  if (headSha !== undefined && headSha !== plan.headSha) {
    throw new Error(`Actual validation jobs belong to head ${JSON.stringify(headSha)}, not planned head ${plan.headSha}.`);
  }

  const selected = new Set(plan.selectedJobs);
  const skipped = new Set(plan.skippedJobs);
  for (const { name } of entries) {
    if (!selected.has(name) && !skipped.has(name)) throw new Error(`Unexpected job "${name}" is not part of the gate plan.`);
  }

  const executed = new Map();
  for (const { name, status } of entries) {
    if (status !== 'success') throw new Error(`Job "${name}" is not successful (${status}).`);
    executed.set(name, status);
  }

  const missing = plan.selectedJobs.filter(job => !executed.has(job));
  if (missing.length) throw new Error(`Required job "${missing[0]}" did not run or has no success evidence.`);

  return {
    ok: true,
    mode: plan.mode,
    headSha: plan.headSha,
    executed: [...executed.keys()].sort(),
    skipped: plan.skippedJobs.map(job => ({ job, reason: plan.reasons[job] })),
  };
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim();
}

function tryGit(cwd, args) {
  try {
    return git(cwd, args);
  } catch {
    return '';
  }
}

export function collectChangedPaths({ cwd = root, baseRef = 'origin/develop', headRef = 'HEAD' } = {}) {
  const mergeBase = git(cwd, ['merge-base', headRef, baseRef]);
  const headSha = git(cwd, ['rev-parse', headRef]);
  const output = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', mergeBase, headRef, '--'], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return { mergeBase, headSha, paths: [...new Set(output.split('\0').filter(Boolean))].sort() };
}

function printPlan(plan, baseSha) {
  console.log(`Change detector (shadow): mode ${plan.mode}`);
  console.log(`Base ref: ${plan.baseRef}${baseSha ? ` (${baseSha})` : ' (unresolved)'}`);
  console.log(`Merge base: ${plan.mergeBase || '(unresolved)'}`);
  console.log(`Head: ${plan.headSha || '(unresolved)'}`);
  console.log(`Branch: ${plan.branch || '(unresolved)'}`);
  console.log(`Reason: ${plan.reasons.mode}`);
  console.log(`Changed paths (${plan.changedPaths.length}):`);
  for (const path of plan.changedPaths) console.log(`  ${path}`);
  console.log(`Selected jobs (${plan.selectedJobs.length}):`);
  for (const job of plan.selectedJobs) console.log(`  ${job}: ${plan.reasons[job]}`);
  console.log(`Skipped jobs (${plan.skippedJobs.length}):`);
  for (const job of plan.skippedJobs) console.log(`  ${job}: ${plan.reasons[job]}`);
}

export function main(argv, { cwd = process.cwd() } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: 'string', default: 'origin/develop' },
      branch: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  const branch = values.branch ?? tryGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const baseSha = tryGit(cwd, ['rev-parse', '--verify', values.base]);
  let collection = { mergeBase: '', headSha: tryGit(cwd, ['rev-parse', 'HEAD']), paths: [] };
  try {
    collection = collectChangedPaths({ cwd, baseRef: values.base });
  } catch (error) {
    console.error(`NOTICE: change detection fell back to full validation: ${error.message}`);
  }
  const plan = classifyChanges({
    branch,
    headSha: collection.headSha,
    baseRef: values.base,
    mergeBase: collection.mergeBase,
    changedPaths: collection.paths,
  });
  if (values.json) console.log(JSON.stringify({ ...plan, baseSha }, null, 2));
  else printPlan(plan, baseSha);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
