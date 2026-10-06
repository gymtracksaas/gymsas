#!/usr/bin/env node
// Read-only SonarQube Cloud quality gate for one merge request head.
//
// This gate never analyses anything, never uploads anything and never changes a
// SonarQube setting. It waits for the analysis of the exact revision the pipeline
// built, then reports the quality gate SonarQube holds for the project.
//
// Two facts, both confirmed by read-only probes against this organization,
// dictate the whole design:
//
//   1. `pullRequest=<n>` on /api/project_analyses/search is silently ignored on
//      this project, so the analysis list is fetched unfiltered and attributed
//      locally by exact revision match.
//   2. The gate is read by the verified analysis key. Scope is accepted only
//      when SonarQube explicitly returns the expected pullRequest.
//
// Analysis history proves the revision; analysisId-bound quality gate status
// proves the gate belongs to that analysis. The returned pullRequest proves MR
// scope. Missing attribution is UNVERIFIED.
//
// The token is read from the documented headless environment variables, is sent
// only as an `Authorization: Bearer` header (the documented SonarQube Cloud
// mechanism), never appears in a URL, a query string, argv or any output.

import { pathToFileURL } from 'node:url';

import {
  SONAR_ORG,
  SONAR_PROJECT_KEY,
  SONAR_SERVER,
  analysisLink,
  isCommitSha,
  redact,
  resolveSonarCredential,
  selectAnalysisForHead,
} from './sonar-pr-status.mjs';

export const API_BASE = `${SONAR_SERVER}/api`;

export const VERDICT = Object.freeze({ PASS: 'PASS', FAIL: 'FAIL', UNVERIFIED: 'UNVERIFIED' });

// Exit codes. Only 0 is a pass, and it is reachable only through an analysis
// whose revision equals CI_COMMIT_SHA. 1 is a genuine quality gate failure;
// 2 is "the gate could not prove anything"; 3 is "nothing arrived in time". They
// stay distinct because they are different claims about the same pipeline.
export const EXIT = Object.freeze({
  PASS: 0,
  GATE_FAILED: 1,
  UNVERIFIED: 2,
  DEADLINE_EXCEEDED: 3,
});

export const USAGE = [
  'usage: node scripts/ci/sonar-gate.mjs',
  '',
  'Required environment: CI_COMMIT_SHA, CI_MERGE_REQUEST_IID, SONARQUBE_CLI_TOKEN.',
  'Accepted credential aliases: SONARQUBE_TOKEN with SONARQUBE_ORG.',
  '',
  'Exit codes: 0 revision-matched pass, 1 quality gate failed,',
  '2 unverified (no attributable analysis, credential or unreadable answer),',
  '3 no analysis for this head arrived before the deadline.',
].join('\n');

// Bounded polling: 25s apart, 10 minutes total, at most 40 read requests, all
// well inside the job's `timeout: 12m`.
const POLL = Object.freeze({
  deadlineMs: 10 * 60 * 1000,
  intervalMs: 25 * 1000,
  requestBudget: 40,
  requestTimeoutMs: 20 * 1000,
  pageSize: 100,
});

// Exported so the test that pins the shipped schedule cannot drift from it.
export const POLL_DEFAULTS_FOR_TEST = Object.freeze({ ...POLL });

// ── endpoints ───────────────────────────────────────────────────────────────

// `pullRequest=` is deliberately absent: this project's endpoint ignores it, so
// sending it would suggest a scoping that does not exist.
export function analysesPath(projectKey = SONAR_PROJECT_KEY, pageSize = POLL.pageSize) {
  return `/project_analyses/search?project=${encodeURIComponent(projectKey)}&ps=${pageSize}`;
}

export function projectStatusPath(analysisId) {
  return `/qualitygates/project_status?analysisId=${encodeURIComponent(analysisId)}`;
}

export { analysisLink };

// ── HTTP ────────────────────────────────────────────────────────────────────

// The token lives in a header and nowhere else. Nothing in a URL is derived
// from it, so a redacted log line can never leak it through a request line.
async function readJson(pathname, { fetchImpl, token, timeoutMs, base = API_BASE }) {
  const url = `${base}${pathname}`;

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? 'the request timed out' : 'the request did not complete';
    return { ok: false, kind: 'transport', transient: true, detail: `${reason} (${pathname})` };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      kind: 'auth',
      transient: false,
      detail:
        `SonarQube rejected the credential with HTTP ${response.status}; the token needs read access ` +
        `to ${projectKeyLabel(pathname)} and must be a user token`,
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      kind: 'http',
      transient: response.status >= 500,
      detail: `SonarQube answered HTTP ${response.status} for ${pathname}`,
    };
  }

  try {
    return { ok: true, payload: await response.json() };
  } catch {
    return {
      ok: false,
      kind: 'shape',
      transient: false,
      detail: `SonarQube returned a body for ${pathname} that is not JSON`,
    };
  }
}

function projectKeyLabel(pathname) {
  const match = /[?&](?:project|projectKey)=([^&]+)/.exec(pathname);
  return match ? decodeURIComponent(match[1]) : SONAR_PROJECT_KEY;
}

// ── payload normalization ────────────────────────────────────────────────────

// Confirmed shape: { projectStatus: { status, conditions: [{ status, metricKey,
// comparator, periodIndex, errorThreshold, actualValue }] } }.
export function normalizeProjectStatus(payload, expectedIid) {
  const projectStatus = payload?.projectStatus ?? null;
  const raw = typeof projectStatus?.status === 'string' ? projectStatus.status.toUpperCase() : null;
  const conditions = Array.isArray(projectStatus?.conditions) ? projectStatus.conditions : [];
  const analysisId = typeof projectStatus?.analysisId === 'string' ? projectStatus.analysisId : null;
  const pullRequest = projectStatus?.pullRequest == null ? null : String(projectStatus.pullRequest);

  return {
    status: raw === 'OK' ? 'OK' : raw === 'ERROR' ? 'ERROR' : raw,
    analysisId,
    pullRequest,
    attributed: Boolean(pullRequest === String(expectedIid)),
    conditionCount: conditions.length,
    failing: conditions
      .filter((condition) => String(condition?.status ?? '').toUpperCase() === 'ERROR')
      .map((condition) => ({
        metric: condition?.metricKey ?? null,
        actual: condition?.actualValue ?? null,
        // The confirmed field is `errorThreshold`; `threshold` is accepted as a
        // fallback so a future response rename degrades into a readable line
        // rather than a crash.
        threshold: condition?.errorThreshold ?? condition?.threshold ?? null,
        comparator: condition?.comparator ?? null,
        periodIndex: condition?.periodIndex ?? null,
      })),
  };
}

function describeNewestOnRecord(latestRecorded, recordedCount) {
  const recorded = `${recordedCount} analysis record${recordedCount === 1 ? '' : 's'} on the project`;
  if (!latestRecorded) return `no ${recorded}`;
  return `newest of the ${recorded} is ${latestRecorded.revision ?? 'a revision SonarQube did not report'} from ${latestRecorded.date ?? 'an unknown date'}`;
}

// ── decision ────────────────────────────────────────────────────────────────

// Revision equality is the precondition of every outcome below, so a SonarQube
// "OK" for a project with no analysis of this head can never reach exit 0.
export function decideOutcome({ expectedRevision, expectedIid, matched, gate }) {
  const reasons = [];

  if (!isCommitSha(expectedRevision)) {
    return {
      exitCode: EXIT.UNVERIFIED,
      verdict: VERDICT.UNVERIFIED,
      revisionVerified: false,
      reasons: [
        expectedRevision
          ? `the expected revision is not a 40-character commit sha: ${redact(String(expectedRevision).slice(0, 80))}`
          : 'CI_COMMIT_SHA is not set, so no analysis can be attributed to this pipeline',
      ],
    };
  }

  if (!matched) {
    return {
      exitCode: EXIT.UNVERIFIED,
      verdict: VERDICT.UNVERIFIED,
      revisionVerified: false,
      reasons: ['no recorded analysis has a revision equal to this pipeline head'],
    };
  }

  if (!matched.key || gate.analysisId !== matched.key || !gate.attributed || gate.pullRequest !== String(expectedIid)) {
    return {
      exitCode: EXIT.UNVERIFIED,
      verdict: VERDICT.UNVERIFIED,
      revisionVerified: true,
      reasons: ['the matching revision exists, but quality gate analysis ID and merge request scope could not both be verified'],
    };
  }

  reasons.push(`analysis ${matched.key ?? '(SonarQube reported no analysis key)'} recorded revision ${matched.revision}${matched.date ? ` from ${matched.date}` : ''}`);

  if (gate.status === 'OK') return { exitCode: EXIT.PASS, verdict: VERDICT.PASS, revisionVerified: true, reasons };
  if (gate.status === 'ERROR') {
    reasons.push(`quality gate failed: ${gate.status}`);
    return { exitCode: EXIT.GATE_FAILED, verdict: VERDICT.FAIL, revisionVerified: true, reasons };
  }

  reasons.push('the quality gate status could not be read from SonarQube');
  return { exitCode: EXIT.UNVERIFIED, verdict: VERDICT.UNVERIFIED, revisionVerified: true, reasons };
}

export function collectWarnings({ gate, revisionVerified }) {
  const warnings = [];
  if (revisionVerified && gate.status === 'OK' && gate.conditionCount === 0) {
    warnings.push(
      'SonarQube reports OK with zero conditions, so the quality gate is satisfied vacuously; ' +
      'revision equality is the only substantive evidence in this run',
    );
  }
  if (revisionVerified) {
    warnings.push(
      'quality gate is tied to the exact analysis ID and intended merge request',
    );
  }
  return warnings;
}

// ── polling ─────────────────────────────────────────────────────────────────

// `now` and `wait` are injected so tests replay the schedule instantly instead
// of spending ten real minutes.
export async function waitForMatchingAnalysis({
  expectedRevision,
  fetchImpl,
  token,
  projectKey,
  base = API_BASE,
  deadlineMs = POLL.deadlineMs,
  intervalMs = POLL.intervalMs,
  requestBudget = POLL.requestBudget,
  requestTimeoutMs = POLL.requestTimeoutMs,
  now = () => Date.now(),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const startedAt = now();
  const path = analysesPath(projectKey);

  let requests = 0;
  let attempted = false;
  let latestRecorded = null;
  let recordedCount = 0;
  let transientDetail = null;
  let stopped = 'deadline';

  for (;;) {
    // The first attempt always happens: the deadline bounds how long the gate
    // waits, it never buys an unverified verdict for free.
    if (attempted && now() - startedAt >= deadlineMs) {
      stopped = 'deadline';
      break;
    }
    if (requests >= requestBudget) {
      stopped = 'request-budget';
      break;
    }

    attempted = true;
    requests += 1;
    const result = await readJson(path, { fetchImpl, token, timeoutMs: requestTimeoutMs, base });

    if (result.ok) {
      transientDetail = null;
      // A 200 without an `analyses` array is a shape this gate was not written
      // against. Polling for it would burn the whole deadline to reach the same
      // answer, so it is terminal and fails closed immediately.
      if (!Array.isArray(result.payload?.analyses)) {
        return {
          matched: null,
          latestRecorded,
          recordedCount,
          requests,
          waitedMs: now() - startedAt,
          stopped: 'unreadable',
          fatalDetail: `SonarQube returned no analyses list for ${path}; the response is not the shape this gate was written against`,
          transientDetail,
        };
      }
      const selection = selectAnalysisForHead(result.payload, expectedRevision);
      latestRecorded = selection.latestRecorded ?? latestRecorded;
      recordedCount = selection.recordedCount;
      if (selection.matched) {
        return {
          matched: selection.matched,
          latestRecorded,
          recordedCount,
          requests,
          waitedMs: now() - startedAt,
          stopped: null,
          transientDetail: null,
        };
      }
    } else if (result.transient) {
      transientDetail = result.detail;
    } else {
      return {
        matched: null,
        latestRecorded,
        recordedCount,
        requests,
        waitedMs: now() - startedAt,
        stopped: 'unreadable',
        fatalDetail: result.detail,
        transientDetail,
      };
    }

    const remaining = deadlineMs - (now() - startedAt);
    if (remaining < intervalMs) {
      stopped = 'deadline';
      break;
    }
    await wait(Math.min(intervalMs, remaining));
  }

  return {
    matched: null,
    latestRecorded,
    recordedCount,
    requests,
    waitedMs: now() - startedAt,
    stopped,
    fatalDetail: null,
    transientDetail,
  };
}

// ── reporting ───────────────────────────────────────────────────────────────

export function formatReport(report) {
  const lines = [];
  lines.push(`SonarQube quality gate — MR !${report.mergeRequestIid}`);
  lines.push(`  organization/project  ${report.organization}/${report.projectKey}`);
  lines.push(`  credential source     ${report.credentialSource ?? 'none'}`);
  lines.push(`  expected revision     ${report.expectedRevision ?? 'UNVERIFIED'}`);
  lines.push(
    `  analyzed revision     ${report.analysis.status === 'MATCHED' ? `MATCHED ${report.analysis.revision}` : 'UNVERIFIED'}` +
      `${report.analysis.date ? ` from ${report.analysis.date}` : ''}`,
  );
  if (report.analysis.status === 'MATCHED') {
    lines.push(`  analysis key          ${report.analysis.key ?? 'UNVERIFIED'}`);
  } else if (report.requests > 0) {
    lines.push(`  analyses recorded     ${describeNewestOnRecord(report.latestRecorded, report.recordedCount)}`);
  }
  lines.push(
    `  quality gate          ${report.qualityGate.status ?? 'UNVERIFIED'}` +
      `${report.qualityGate.conditionCount === null ? '' : ` (${report.qualityGate.conditionCount} condition${report.qualityGate.conditionCount === 1 ? '' : 's'})`}` +
      `${report.revisionVerified ? '' : ' (not attributable to this head)'}`,
  );
  for (const condition of report.qualityGate.failing) {
    lines.push(`      FAIL ${condition.metric}: ${condition.actual} violates ${condition.comparator} ${condition.threshold}`);
  }
  lines.push(`  polling               ${report.requests} read request${report.requests === 1 ? '' : 's'} over ${Math.round(report.waitedMs / 1000)}s`);
  lines.push(`  analysis link         ${report.analysisLink}`);
  lines.push(`  verdict               ${report.verdict} (exit ${report.exitCode})`);
  for (const reason of report.reasons) lines.push(`  reason                ${reason}`);
  for (const warning of report.warnings) lines.push(`  warning               ${warning}`);
  return lines.join('\n');
}

// ── orchestration ───────────────────────────────────────────────────────────

export async function runGate(options = {}) {
  const {
    env = process.env,
    fetchImpl = globalThis.fetch,
    projectKey = SONAR_PROJECT_KEY,
    base = env.SONARQUBE_CLI_SERVER || env.SONARQUBE_SERVER || API_BASE,
    deadlineMs = POLL.deadlineMs,
    intervalMs = POLL.intervalMs,
    requestBudget = POLL.requestBudget,
    requestTimeoutMs = POLL.requestTimeoutMs,
    now = () => Date.now(),
    wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = options;

  const credential = resolveSonarCredential(env);
  const secrets = credential.token ? [credential.token] : [];
  const expectedRevision = typeof env.CI_COMMIT_SHA === 'string' ? env.CI_COMMIT_SHA.trim() : null;
  const rawIid = typeof env.CI_MERGE_REQUEST_IID === 'string' ? env.CI_MERGE_REQUEST_IID.trim() : '';
  const mergeRequestIid = /^[1-9][0-9]*$/.test(rawIid) ? rawIid : null;

  const report = {
    mergeRequestIid: mergeRequestIid ?? 'UNVERIFIED',
    organization: credential.org || SONAR_ORG,
    projectKey,
    credentialSource: credential.tokenSource,
    expectedRevision: isCommitSha(expectedRevision) ? expectedRevision.toLowerCase() : null,
    analysis: { status: 'UNVERIFIED', key: null, revision: null, date: null },
    recordedCount: 0,
    latestRecorded: null,
    qualityGate: { status: null, conditionCount: null, failing: [] },
    analysisLink: analysisLink(projectKey),
    requests: 0,
    waitedMs: 0,
    verdict: VERDICT.UNVERIFIED,
    exitCode: EXIT.UNVERIFIED,
    reasons: [],
    warnings: [],
  };

  const blocked = [];
  if (mergeRequestIid === null) {
    blocked.push(
      rawIid
        ? `CI_MERGE_REQUEST_IID is not a merge request IID: ${redact(rawIid.slice(0, 80), secrets)}`
        : 'CI_MERGE_REQUEST_IID is not set, so this pipeline is not an identified merge request',
    );
  }
  if (!isCommitSha(expectedRevision)) {
    blocked.push(
      expectedRevision
        ? `CI_COMMIT_SHA is not a 40-character commit sha: ${redact(expectedRevision.slice(0, 80), secrets)}`
        : 'CI_COMMIT_SHA is not set, so no analysis can be attributed to this pipeline',
    );
  }
  if (!credential.token) {
    blocked.push(
      'no SonarQube credential is available; set SONARQUBE_CLI_TOKEN with SONARQUBE_CLI_ORG ' +
        '(or the SONARQUBE_TOKEN/SONARQUBE_ORG alias pair) as a masked, protected variable',
    );
  }

  if (blocked.length > 0) {
    report.reasons = blocked;
    report.output = redact(formatReport(report), secrets);
    return report;
  }

  const waitResult = await waitForMatchingAnalysis({
    expectedRevision: expectedRevision.toLowerCase(),
    fetchImpl,
    token: credential.token,
    projectKey,
    base: String(base).replace(/\/+$/, ''),
    deadlineMs,
    intervalMs,
    requestBudget,
    requestTimeoutMs,
    now,
    wait,
  });

  report.recordedCount = waitResult.recordedCount;
  report.latestRecorded = waitResult.latestRecorded;
  report.requests = waitResult.requests;
  report.waitedMs = waitResult.waitedMs;

  if (!waitResult.matched) {
    report.analysis.status = 'UNVERIFIED';
    report.qualityGate.conditionCount = null;

    if (waitResult.fatalDetail) {
      report.exitCode = EXIT.UNVERIFIED;
      report.reasons = [
        waitResult.fatalDetail,
        'the gate could not read SonarQube, so no analysis of this pipeline head could be verified',
      ];
    } else {
      report.exitCode = EXIT.DEADLINE_EXCEEDED;
      const waited = `${Math.round(waitResult.waitedMs / 1000)}s`;
      const budget =
        waitResult.stopped === 'request-budget'
          ? `the read request budget of ${requestBudget} was spent`
          : `the ${Math.round(deadlineMs / 1000)}s deadline passed`;
      report.reasons = [
        `no analysis matching this merge request head is recorded after ${waited}: expected ${expectedRevision.toLowerCase()}`,
        `${describeNewestOnRecord(waitResult.latestRecorded, waitResult.recordedCount)}`,
        `${budget}; this head was never analysed on a SonarQube project analysis, so the quality gate cannot be claimed`,
      ];
      if (waitResult.transientDetail) report.warnings.push(`last unreadable attempt: ${waitResult.transientDetail}`);
    }

    report.output = redact(formatReport(report), secrets);
    return report;
  }

  report.analysis.status = 'MATCHED';
  report.analysis.revision = waitResult.matched.revision;
  report.analysis.date = waitResult.matched.date ?? null;
  report.analysis.key = waitResult.matched.key ?? null;

  if (!waitResult.matched.key) {
    report.exitCode = EXIT.UNVERIFIED;
    report.reasons = ['the matching analysis has no analysis ID, so its quality gate cannot be attributed'];
    report.output = redact(formatReport(report), secrets);
    return report;
  }

  const gateRead = await readJson(projectStatusPath(waitResult.matched.key), {
    fetchImpl,
    token: credential.token,
    timeoutMs: requestTimeoutMs,
    base: String(base).replace(/\/+$/, ''),
  });
  report.requests += 1;

  if (!gateRead.ok) {
    report.qualityGate.status = null;
    report.qualityGate.conditionCount = null;
    report.exitCode = EXIT.UNVERIFIED;
    report.verdict = VERDICT.UNVERIFIED;
    report.reasons = [
      `an analysis of ${waitResult.matched.revision} exists, but ${gateRead.detail}`,
      'a pass cannot be claimed from a revision match alone while the quality gate status is unknown',
    ];
    report.output = redact(formatReport(report), secrets);
    return report;
  }

  const gate = normalizeProjectStatus(gateRead.payload, mergeRequestIid);
  report.qualityGate = gate;

  const decision = decideOutcome({ expectedRevision: expectedRevision.toLowerCase(), expectedIid: mergeRequestIid, matched: waitResult.matched, gate });
  report.verdict = decision.verdict;
  report.exitCode = decision.exitCode;
  report.reasons = decision.reasons;
  report.warnings = collectWarnings({ gate, revisionVerified: decision.revisionVerified });
  report.output = redact(formatReport(report), secrets);
  return report;
}

export async function main(env = process.env, overrides = {}) {
  return runGate({ env, ...overrides });
}

// A pass goes to stdout so a `set -e` job log ends on the verdict; every other
// outcome goes to stderr. Neither stream ever sees a credential.
export function emit(result, { stdout = process.stdout, stderr = process.stderr } = {}) {
  const stream = result.exitCode === EXIT.PASS ? stdout : stderr;
  stream.write(`${result.output}\n`);
  return result.exitCode;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  process.exitCode = emit(await main());
}
