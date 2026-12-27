#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const OWNER = 'gymtracksaas';
const NAME = 'gymsas';
const POLL_MS = 10000;
const WAIT_LIMIT_MS = 20 * 60000;
const REQUEST_TIMEOUT_MS = 30000;
const MAX_READ_FAILURES = 3;
const MAX_FAILED_LOGS = 3;
const LOG_CONTEXT_LINES = 25;
const GATES = {
  develop: { workflow: 'GymTrack CI', check: 'validation-gate' },
  main: { workflow: 'GymTrack release', check: 'release-gate' },
};
const EXIT_CODES = { PASSED: 0, FAILED: 1, UNVERIFIED: 2, PENDING: 3 };
const GOOD_CONCLUSIONS = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
const usage = 'usage: pnpm pr:status <pull-request-number> [--wait]';

const COMMIT_FIELDS = `oid statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes {
  __typename
  ... on CheckRun { databaseId name status conclusion checkSuite { status workflowRun { databaseId event workflow { name } } } }
  ... on StatusContext { context state }
} } }`;
const QUERY = `query($number: Int!) { repository(owner: "${OWNER}", name: "${NAME}") { pullRequest(number: $number) {
  number title state isDraft baseRefName baseRef { target { oid } } headRefName headRefOid mergeStateStatus reviewDecision
  reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved path line comments(first: 1) { nodes { author { login } body } } } }
  commits(last: 1) { nodes { commit { ${COMMIT_FIELDS} } } }
  potentialMergeCommit { oid parents(first: 3) { nodes { oid } } }
  mergeCommit { ${COMMIT_FIELDS} }
} } }`;

export function parseArgs(argv) {
  const wait = argv.includes('--wait');
  const rest = argv.filter(arg => arg !== '--wait');
  if (rest.length !== 1 || !/^[1-9]\d{0,8}$/.test(rest[0])) throw new Error(usage);
  return { number: Number(rest[0]), wait };
}

export function oneLine(value, limit = 200) {
  const text = String(value ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function readCheck(node) {
  if (node.__typename === 'StatusContext') {
    const state = node.state === 'EXPECTED' ? 'PENDING' : node.state;
    return { id: 0, name: node.context, workflow: null, runId: null, event: null, done: state !== 'PENDING', ok: state === 'SUCCESS', result: state };
  }
  const run = node.checkSuite?.workflowRun;
  const done = node.status === 'COMPLETED';
  return {
    id: node.databaseId,
    name: node.name,
    workflow: run?.workflow?.name ?? null,
    runId: run?.databaseId ?? null,
    event: run?.event ?? null,
    runDone: node.checkSuite?.status === 'COMPLETED',
    done,
    ok: done && GOOD_CONCLUSIONS.has(node.conclusion),
    result: done ? node.conclusion : node.status,
  };
}

function latestChecks(checks) {
  const newestRun = new Map();
  for (const check of checks) {
    const key = `${check.workflow}\0${check.event}`;
    newestRun.set(key, Math.max(newestRun.get(key) ?? 0, check.runId ?? 0));
  }
  const latest = new Map();
  for (const check of checks) {
    if ((check.runId ?? 0) !== newestRun.get(`${check.workflow}\0${check.event}`)) continue;
    const key = `${check.workflow}\0${check.event}\0${check.name}`;
    if (!latest.has(key) || latest.get(key).id < check.id) latest.set(key, check);
  }
  return [...latest.values()];
}

function gateVerdict(gate, gateChecks) {
  if (gateChecks.some(check => check.done && !check.ok && (check.runDone || check.name !== gate.check))) return 'FAILED';
  const result = gateChecks.find(check => check.name === gate.check);
  return result?.result === 'SUCCESS' && gateChecks.every(check => check.done && check.runDone) ? 'PASSED' : 'PENDING';
}

export function evaluate(pull) {
  const merged = pull.state === 'MERGED';
  const commit = merged ? pull.mergeCommit : pull.commits?.nodes?.[0]?.commit;
  const gate = Object.hasOwn(GATES, pull.baseRefName) ? GATES[pull.baseRefName] : null;
  const contexts = commit?.statusCheckRollup?.contexts;
  const checks = latestChecks((contexts?.nodes ?? []).map(readCheck));
  const event = merged ? 'push' : 'pull_request';
  const gateChecks = gate ? checks.filter(check => check.workflow === gate.workflow && check.event === event) : [];
  const base = merged ? null : pull.baseRef?.target?.oid ?? null;
  let limitation = null;
  if (!commit?.oid) limitation = 'GitHub returned no commit for this pull request';
  else if (!merged && commit.oid !== pull.headRefOid) limitation = 'the listed commit is not the current head; run the command again';
  else if (!merged && !base) limitation = 'GitHub returned no current commit for the base branch';
  else if (!gate) limitation = `no CI gate is defined for base ${oneLine(pull.baseRefName)}`;
  else if (contexts?.pageInfo?.hasNextPage) limitation = 'more than 100 checks were reported, so the list is incomplete';
  return {
    pull,
    merged,
    sha: commit?.oid ?? null,
    base,
    candidate: null,
    gate,
    runId: gateChecks[0]?.runId ?? null,
    checks,
    limitation,
    verdict: limitation ? 'UNVERIFIED' : gateVerdict(gate, gateChecks),
  };
}

export function logExcerpt(log) {
  const lines = String(log).split(/\r?\n/)
    .map(line => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').replace(/\u001B\[[\d;]*[A-Za-z]/g, ''));
  const first = lines.findIndex(line => line.startsWith('##[error]'));
  const end = first === -1 ? lines.length : first + 1;
  return lines.slice(Math.max(0, end - LOG_CONTEXT_LINES), end).map(line => oneLine(line, 300)).filter(Boolean);
}

function formatReport({ report, alerts, logs }) {
  const { pull, checks } = report;
  const failed = checks.filter(check => check.done && !check.ok);
  const count = result => checks.filter(check => check.result === result).length;
  const pending = checks.filter(check => !check.done);
  const threads = pull.reviewThreads?.nodes?.filter(thread => !thread.isResolved) ?? [];
  const label = check => `${oneLine(check.workflow ?? 'status', 60)} / ${oneLine(check.name, 80)} ${check.result}`;
  const lines = [
    `PR #${pull.number} ${pull.state}${pull.isDraft ? ' DRAFT' : ''} | ${oneLine(pull.headRefName, 100)} -> ${oneLine(pull.baseRefName, 100)} | ${oneLine(pull.title)}`,
    `${report.merged ? 'merge commit' : 'head'} ${report.sha ?? 'unknown'}`,
    ...(report.merged ? [] : [`base ${report.base ?? 'unknown'}, tested merge ${report.candidate ?? 'not verified'}`]),
    `gate ${report.gate?.check ?? 'none'}${report.runId ? ` in run ${report.runId}` : ''}: ${report.verdict}`,
    `checks ${count('SUCCESS')} passed, ${count('SKIPPED')} skipped, ${count('NEUTRAL')} neutral, ${failed.length} failed, ${pending.length} pending`,
    ...failed.map(check => `  failed: ${label(check)}`),
    ...pending.map(check => `  pending: ${label(check)}`),
  ];
  if (!report.merged) {
    lines.push(`merge state ${pull.mergeStateStatus ?? 'unknown'}, review ${pull.reviewDecision ?? 'none'}, code scanning alerts ${alerts}`);
  }
  lines.push(`unresolved threads ${threads.length}${pull.reviewThreads?.pageInfo?.hasNextPage ? ' (first 100 read)' : ''}`);
  for (const thread of threads) {
    const comment = thread.comments?.nodes?.[0];
    lines.push(`  ${oneLine(thread.path)}:${thread.line ?? '?'} ${oneLine(comment?.author?.login ?? 'unknown', 40)}: ${oneLine(comment?.body)}`);
  }
  for (const { check, excerpt } of logs) lines.push(`log ${label(check)}`, ...excerpt.map(line => `  ${line}`));
  if (report.limitation) lines.push(`limitation ${report.limitation}`);
  return lines.join('\n');
}

function findGh() {
  const names = process.platform === 'win32' ? ['gh.exe'] : ['gh'];
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    for (const name of names) {
      const path = join(directory, name);
      try {
        accessSync(path, constants.X_OK);
        if (statSync(path).isFile()) return path;
      } catch {
        continue;
      }
    }
  }
  throw new Error('GitHub CLI is not installed. Install gh and run gh auth login.');
}

export function runGh(args) {
  return new Promise((done, reject) => {
    const child = spawn(findGh(), args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: REQUEST_TIMEOUT_MS });
    const output = { stdout: [], stderr: [] };
    for (const stream of ['stdout', 'stderr']) child[stream].on('data', data => output[stream].push(data));
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) done(Buffer.concat(output.stdout).toString('utf8'));
      else reject(new Error(oneLine(Buffer.concat(output.stderr).toString('utf8')) || 'gh did not finish'));
    });
  });
}

async function readPull(number, gh) {
  const payload = JSON.parse(await gh(['api', 'graphql', '-F', `number=${number}`, '-f', `query=${QUERY}`]));
  const pull = payload?.data?.repository?.pullRequest;
  if (!pull) throw new Error(`GitHub did not return pull request ${number}`);
  return pull;
}

async function readAlerts(number, gh) {
  try {
    const alerts = JSON.parse(await gh(['api', `repos/${OWNER}/${NAME}/code-scanning/alerts?ref=refs/pull/${number}/merge&state=open&per_page=100`]));
    if (!Array.isArray(alerts)) return 'unavailable';
    return alerts.length === 100 ? '100 or more' : String(alerts.length);
  } catch {
    return 'unavailable';
  }
}

async function readLog(id, gh) {
  const path = `repos/${OWNER}/${NAME}/actions/jobs/${id}/logs`;
  try {
    return await gh(['api', path, '--allow-escape-sequences']);
  } catch (error) {
    if (!/unknown flag/i.test(error.message)) throw error;
    return gh(['api', path]);
  }
}

async function readLogs(checks, gh) {
  const failed = checks.filter(check => check.done && !check.ok && check.runId && !check.name.endsWith('-gate')).slice(0, MAX_FAILED_LOGS);
  return Promise.all(failed.map(async check => {
    try {
      return { check, excerpt: logExcerpt(await readLog(check.id, gh)) };
    } catch (error) {
      return { check, excerpt: [`log unavailable: ${oneLine(error.message)}`] };
    }
  }));
}

async function readCandidate(number, report, gh) {
  const run = JSON.parse(await gh(['api', `repos/${OWNER}/${NAME}/actions/runs/${report.runId}`]));
  if (run?.id !== report.runId || run.event !== 'pull_request' || run.head_sha !== report.sha) throw new Error('the CI run does not match the current head');
  const workflows = Array.isArray(run.referenced_workflows) ? run.referenced_workflows : [];
  const commits = new Set(workflows.map(workflow => workflow.sha));
  const [oid] = commits;
  if (commits.size !== 1 || !/^[0-9a-f]{40}$/.test(oid) || workflows.some(workflow => workflow.ref !== `refs/pull/${number}/merge`)) {
    throw new Error('the CI run does not name one merge commit of this pull request');
  }
  const known = report.pull.potentialMergeCommit;
  const parents = known?.oid === oid
    ? known.parents?.nodes?.map(parent => parent.oid)
    : JSON.parse(await gh(['api', `repos/${OWNER}/${NAME}/git/commits/${oid}`])).parents?.map(parent => parent.sha);
  return { oid, parents: Array.isArray(parents) ? parents : [] };
}

async function verifyCandidate(number, report, gh) {
  if (report.merged || !report.runId || !['PASSED', 'PENDING'].includes(report.verdict)) return report;
  const unverified = limitation => ({ ...report, verdict: 'UNVERIFIED', limitation });
  let candidate;
  try {
    candidate = await readCandidate(number, report, gh);
  } catch (error) {
    return report.verdict === 'PENDING' ? report : unverified(`cannot confirm which merge commit CI tested: ${oneLine(error.message)}`);
  }
  const [base, head, ...others] = candidate.parents;
  if (head !== report.sha || others.length) return unverified(`CI tested merge ${candidate.oid}, which does not belong to the current head`);
  if (base !== report.base) return unverified(`CI tested base ${oneLine(base, 40)}, but ${oneLine(report.pull.baseRefName, 100)} is now ${report.base}; update the branch and run CI again`);
  return { ...report, candidate: candidate.oid };
}

async function waitForGate(number, first, { gh, sleep, now }) {
  const deadline = now() + WAIT_LIMIT_MS;
  let report = first;
  let failures = 0;
  while (report.verdict === 'PENDING' && now() < deadline) {
    await sleep(POLL_MS);
    let next;
    try {
      next = evaluate(await readPull(number, gh));
      failures = 0;
    } catch (error) {
      failures += 1;
      if (failures >= MAX_READ_FAILURES) throw error;
      continue;
    }
    if (next.sha !== first.sha) {
      return { ...next, verdict: 'UNVERIFIED', limitation: `the commit changed from ${first.sha} while waiting; run the command again` };
    }
    if (next.base !== first.base) {
      return { ...next, verdict: 'UNVERIFIED', limitation: `the base changed from ${first.base} while waiting; update the branch and run CI again` };
    }
    report = next;
  }
  return report;
}

export async function main(argv, { gh = runGh, sleep = ms => new Promise(done => setTimeout(done, ms)), now = Date.now } = {}) {
  try {
    const { number, wait } = parseArgs(argv);
    let current = evaluate(await readPull(number, gh));
    if (wait && current.verdict === 'PENDING') {
      current = await verifyCandidate(number, current, gh);
      if (current.verdict === 'PENDING') current = await waitForGate(number, current, { gh, sleep, now });
    }
    const [report, alerts, logs] = await Promise.all([
      verifyCandidate(number, current, gh),
      current.merged ? null : readAlerts(number, gh),
      readLogs(current.checks, gh),
    ]);
    return { exitCode: EXIT_CODES[report.verdict], output: formatReport({ report, alerts, logs }) };
  } catch (error) {
    return { exitCode: EXIT_CODES.UNVERIFIED, output: `pr:status UNVERIFIED: ${oneLine(error.message, 400)}` };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { exitCode, output } = await main(process.argv.slice(2));
  process.stdout.write(`${output}\n`);
  process.exitCode = exitCode;
}
