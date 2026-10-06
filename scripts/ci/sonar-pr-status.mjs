#!/usr/bin/env node
// Read-only SonarQube diagnostic for a single merge request.
//
// `pnpm sonar:pr <iid> [--json]`
//
// This script NEVER writes to SonarQube. It reads analyses, the quality gate
// and project-context issues/measures, and never accepts a token on the command line:
// credentials reach the CLI through the documented headless environment
// variables only.
//
// Exit codes are anchored on one fact -- an analysis whose `revision` equals
// the expected merge request head. SonarQube answers `OK` for a pull request
// that has never been analyzed (verified live against this organization), so
// the quality gate alone can never be used to claim a pass.

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// No repository config file declares these, so they are pinned here with the
// live values confirmed against the organization.
export const SONAR_ORG = 'trackgym101';
export const SONAR_PROJECT_KEY = 'trackgym101_gymsas';
export const SONAR_SERVER = 'https://sonarcloud.io';

export const GITLAB_PROJECT_PATH = 'trackgym101/gymsas';
const DEFAULT_GITLAB_API_URL = 'https://gitlab.com/api/v4';

const DEFAULT_TIMEOUT_MS = 60000;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;

const USAGE = 'usage: pnpm sonar:pr <merge-request-iid> [--json]';

export const UNVERIFIED = 'UNVERIFIED';

// ── input ───────────────────────────────────────────────────────────────────

export function parseArgs(argv) {
  let iid = null;
  let json = false;

  for (const arg of argv) {
    if (arg === '--json') {
      if (json) throw new Error(`--json given twice\n${USAGE}`);
      json = true;
      continue;
    }
    if (arg.startsWith('-')) throw new Error(`unknown option '${arg}'\n${USAGE}`);
    if (iid !== null) throw new Error(`unexpected extra argument '${arg}'\n${USAGE}`);
    if (!/^[1-9][0-9]*$/.test(arg)) {
      throw new Error(`'${arg}' is not a positive integer merge request IID\n${USAGE}`);
    }
    if (!Number.isSafeInteger(Number(arg))) {
      throw new Error(`'${arg}' is not a usable merge request IID\n${USAGE}`);
    }
    iid = Number(arg);
  }

  if (iid === null) throw new Error(`a merge request IID is required\n${USAGE}`);
  return { iid, json };
}

// ── credentials ─────────────────────────────────────────────────────────────

// Both documented headless variable pairs are accepted. The CLI pair wins.
// The token value itself is never returned by any reporting path.
export function resolveSonarCredential(env) {
  const cliToken = env.SONARQUBE_CLI_TOKEN;
  const aliasToken = env.SONARQUBE_TOKEN;
  const cliOrg = env.SONARQUBE_CLI_ORG;
  const aliasOrg = env.SONARQUBE_ORG;

  const tokenSource = cliToken
    ? 'SONARQUBE_CLI_TOKEN'
    : aliasToken
      ? 'SONARQUBE_TOKEN (legacy alias)'
      : null;
  const orgSource = cliOrg
    ? 'SONARQUBE_CLI_ORG'
    : aliasOrg
      ? 'SONARQUBE_ORG (legacy alias)'
      : null;

  return {
    token: cliToken || aliasToken || null,
    org: cliOrg || aliasOrg || null,
    tokenSource,
    orgSource,
  };
}

// Child processes only ever see the canonical pair, so the CLI has exactly one
// credential source and the alias names cannot be mistaken for CLI variables.
export function buildChildEnv(env, credential) {
  const childEnv = { ...env };
  delete childEnv.SONARQUBE_TOKEN;
  delete childEnv.SONARQUBE_ORG;
  if (credential.token) childEnv.SONARQUBE_CLI_TOKEN = credential.token;
  if (credential.org) childEnv.SONARQUBE_CLI_ORG = credential.org;
  return childEnv;
}

// ── redaction ───────────────────────────────────────────────────────────────

export function redact(text, secrets = []) {
  let output = String(text ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 6) {
      output = output.split(secret).join('[REDACTED]');
    }
  }
  return output
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s:@]+@/g, '$1[REDACTED]:[REDACTED]@')
    .replace(
      /\b(token|private[-_]?token|password|passwd|secret|api[-_]?key|bearer)\b(\s*[=:]\s*|%3D)([^&\s"',}]+)/gi,
      '$1$2[REDACTED]',
    );
}

// ── parsing CLI output ──────────────────────────────────────────────────────

// The CLI prints human preamble lines (for example "Using project key: ...")
// before the JSON body on stdout, so the first object has to be located.
export function extractJson(stdout) {
  const text = String(stdout ?? '');
  const start = text.search(/^\{/m);
  if (start === -1) throw new Error('the SonarQube CLI did not return a JSON object');
  const slice = sliceJsonObject(text, start);
  if (slice === null) throw new Error('the SonarQube CLI returned a truncated JSON object');
  return JSON.parse(slice);
}

function sliceJsonObject(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

// ── subprocess access ───────────────────────────────────────────────────────

export function defaultRunner(command, args, options) {
  return spawnSync(command, args, { shell: false, ...options });
}

function describeFailure(result) {
  const parts = [];
  if (result.error) parts.push(redact(result.error.message, []));
  if (typeof result.status === 'number') parts.push(`exit ${result.status}`);
  const stderr = String(result.stderr ?? '').trim();
  if (stderr) parts.push(stderr.split('\n').slice(0, 3).join(' '));
  return redact(parts.join('; ') || 'no output', []);
}

// `runner` is injectable so tests can replay recorded responses.
export function runSonarJson(args, { runner, env, command, timeoutMs, secrets }) {
  const result = runner(command, args, {
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: MAX_CAPTURE_BYTES,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (result.error) throw new Error(`could not run '${command}': ${describeFailure(result)}`);
  if (result.status !== 0) {
    throw new Error(`'${command} ${args.join(' ')}' failed: ${describeFailure(result)}`);
  }

  try {
    return extractJson(result.stdout);
  } catch (error) {
    throw new Error(redact(`${error.message} (command: ${command} ${args.join(' ')})`, secrets));
  }
}

// ── expected merge request head ─────────────────────────────────────────────

export function isCommitSha(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/i.test(value);
}

export async function readExpectedHeadFromGitLab(iid, { env, fetchImpl }) {
  const token = env.GITLAB_API_TOKEN || env.GITLAB_TOKEN;
  if (!token || typeof fetchImpl !== 'function') return null;

  const base = (env.GITLAB_API_URL || DEFAULT_GITLAB_API_URL).replace(/\/+$/, '');
  const url = `${base}/projects/${encodeURIComponent(GITLAB_PROJECT_PATH)}/merge_requests/${iid}`;

  let response;
  try {
    response = await fetchImpl(url, {
      headers: { 'PRIVATE-TOKEN': token, accept: 'application/json' },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;

  let body;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  // `.sha` is the merge request's current head at read time.
  if (!isCommitSha(body?.sha)) return null;

  return {
    sha: body.sha.toLowerCase(),
    source: 'gitlab-api',
    authoritative: true,
    note: `GitLab merge request head, read from ${base}`,
  };
}

// GitLab publishes the merge request head under its own ref namespace. A local
// mirror of it is only as fresh as the last fetch, so it is never authoritative.
export function readExpectedHeadFromLocalMirror(iid, { runner, env, command, timeoutMs }) {
  const ref = `refs/remotes/origin/merge-requests/${iid}/head`;
  const result = runner(command, ['rev-parse', '--verify', '--quiet', ref], {
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: MAX_CAPTURE_BYTES,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (result.error || result.status !== 0) return null;
  const sha = String(result.stdout ?? '').trim();
  if (!isCommitSha(sha)) return null;

  return {
    sha: sha.toLowerCase(),
    source: 'local-mr-ref-mirror',
    authoritative: false,
    note: `local mirror of ${ref}, only as fresh as the last fetch; not the live merge request head`,
  };
}

export async function resolveExpectedHead(iid, deps) {
  const fromApi = await readExpectedHeadFromGitLab(iid, deps);
  if (fromApi) return fromApi;

  const fromMirror = readExpectedHeadFromLocalMirror(iid, deps);
  if (fromMirror) return fromMirror;

  return {
    sha: null,
    source: 'unverified',
    authoritative: false,
    note: 'no read-only source could supply the merge request head; set GITLAB_API_TOKEN or fetch origin so refs/remotes/origin/merge-requests/<iid>/head exists',
  };
}

// ── SonarQube reads ─────────────────────────────────────────────────────────

// `/api/project_analyses/search` silently ignores `pullRequest=` on this
// project (verified live) and returns 404 for a branch with no analysis, so
// the branch filter cannot be relied on either. The full list is fetched and
// matched locally against the expected head.
export function analysisSearchEndpoint(projectKey) {
  return `/api/project_analyses/search?project=${encodeURIComponent(projectKey)}&ps=100`;
}

export function measuresEndpoint(projectKey) {
  return `/api/measures/component?component=${encodeURIComponent(projectKey)}&metricKeys=new_duplicated_lines_density`;
}

// Attribution is exact-match only. Nothing else is ever substituted for the
// analyzed revision of the merge request head.
export function selectAnalysisForHead(analysesPayload, expectedSha) {
  const analyses = Array.isArray(analysesPayload?.analyses) ? analysesPayload.analyses : [];

  if (!isCommitSha(expectedSha)) {
    return {
      matched: null,
      reason: 'the expected merge request head is unknown, so no analysis can be attributed to this merge request',
      recordedCount: analyses.length,
      recordedRevisions: analyses.map((entry) => entry?.revision ?? null),
      latestRecorded: latestRecorded(analyses),
    };
  }

  const wanted = expectedSha.toLowerCase();
  const match = analyses.find(
    (entry) => typeof entry?.revision === 'string' && entry.revision.toLowerCase() === wanted,
  );

  if (match) {
    return {
      matched: { revision: match.revision.toLowerCase(), date: match.date ?? null, key: match.key ?? null },
      reason: null,
      recordedCount: analyses.length,
      recordedRevisions: analyses.map((entry) => entry?.revision ?? null),
      latestRecorded: latestRecorded(analyses),
    };
  }

  return {
    matched: null,
    reason: analyses.length === 0
      ? 'SonarQube has no recorded analysis for this project'
      : 'no recorded analysis has a revision equal to the expected merge request head',
    recordedCount: analyses.length,
    recordedRevisions: analyses.map((entry) => entry?.revision ?? null),
    latestRecorded: latestRecorded(analyses),
  };
}

function latestRecorded(analyses) {
  const dated = analyses.filter((entry) => typeof entry?.date === 'string');
  if (dated.length === 0) return null;
  const newest = dated.reduce((best, entry) => (entry.date > best.date ? entry : best));
  return { revision: newest.revision ?? null, date: newest.date };
}

export function normalizeQualityGate(payload, iid) {
  const gate = payload?.qualityGate ?? null;
  const status = typeof gate?.status === 'string' ? gate.status.toUpperCase() : null;
  const conditions = Array.isArray(gate?.conditions) ? gate.conditions : [];
  const pullRequest = gate?.pullRequest == null ? null : String(gate.pullRequest);
  return {
    status: status === 'OK' ? 'OK' : status === 'ERROR' ? 'ERROR' : status,
    pullRequest,
    attributed: pullRequest === String(iid),
    reportedFor: pullRequest != null ? `pullRequest ${pullRequest}` : 'project context (SonarQube omitted pullRequest)',
    conditionCount: conditions.length,
    failing: conditions
      .filter((condition) => String(condition?.status ?? '').toUpperCase() === 'ERROR')
      .map((condition) => ({
        metric: condition?.metric ?? null,
        actualValue: condition?.actualValue ?? null,
        threshold: condition?.threshold ?? null,
      })),
  };
}

export function readNewCodeDuplication(measuresPayload) {
  const measures = measuresPayload?.component?.measures;
  if (!Array.isArray(measures)) return null;
  const measure = measures.find((entry) => entry?.metric === 'new_duplicated_lines_density');
  const period = Array.isArray(measure?.periods) ? measure.periods.find((entry) => entry?.index === 1) : null;
  return typeof period?.value === 'string' ? period.value : null;
}

export function resolveComponentPath(componentKey, componentsByKey, projectKey) {
  if (typeof componentKey !== 'string') return null;
  const entry = componentsByKey.get(componentKey);
  if (typeof entry?.path === 'string') return entry.path;
  if (typeof entry?.longName === 'string') return entry.longName;
  const prefix = `${projectKey}:`;
  return componentKey.startsWith(prefix) ? componentKey.slice(prefix.length) : componentKey;
}

export function summarizeNewCodeIssues(issuesPayload, projectKey) {
  const issues = Array.isArray(issuesPayload?.issues) ? issuesPayload.issues : [];
  const componentsByKey = new Map(
    (Array.isArray(issuesPayload?.components) ? issuesPayload.components : [])
      .filter((entry) => typeof entry?.key === 'string')
      .map((entry) => [entry.key, entry]),
  );

  return issues.map((issue) => ({
    rule: issue?.rule ?? null,
    severity: issue?.severity ?? null,
    file: resolveComponentPath(issue?.component, componentsByKey, projectKey),
    line: typeof issue?.line === 'number' ? issue.line : (issue?.textRange?.startLine ?? null),
    message: issue?.message ?? null,
  }));
}

export function analysisLink(projectKey) {
  return `${SONAR_SERVER}/summary/new_code?id=${encodeURIComponent(projectKey)}`;
}

// ── decision ────────────────────────────────────────────────────────────────

// A pass requires an attributed analysis. Everything else is exit 2, because
// "unverified" and "failed" are different claims and must not be merged.
export function decideOutcome({ expectedHead, selection, gate }) {
  const reasons = [];

  if (expectedHead?.authoritative !== true) {
    reasons.push(expectedHead?.note
      ? `expected head is provisional: ${expectedHead.note}`
      : 'expected head is not an authoritative live GitLab merge request head');
    return { exitCode: 2, revisionVerified: false, verdict: UNVERIFIED, reasons };
  }

  if (!isCommitSha(expectedHead?.sha)) {
    reasons.push(expectedHead?.note ? `expected head ${UNVERIFIED}: ${expectedHead.note}` : `expected head ${UNVERIFIED}`);
    return { exitCode: 2, revisionVerified: false, verdict: UNVERIFIED, reasons };
  }

  if (!selection.matched) {
    reasons.push(`analyzed revision ${UNVERIFIED}: ${selection.reason}`);
    return { exitCode: 2, revisionVerified: false, verdict: UNVERIFIED, reasons };
  }

  reasons.push(`analyzed revision ${selection.matched.revision.slice(0, 12)} matches the expected merge request head`);

  if (gate.attributed !== true || gate.pullRequest == null) {
    reasons.push('quality gate is project context because SonarQube did not confirm the merge request scope');
    return { exitCode: 2, revisionVerified: true, verdict: UNVERIFIED, reasons };
  }

  if (gate.status === 'OK') return { exitCode: 0, revisionVerified: true, verdict: 'PASS', reasons };
  if (gate.status === 'ERROR') {
    reasons.push(`quality gate failed: ${gate.status}`);
    return { exitCode: 1, revisionVerified: true, verdict: 'FAIL', reasons };
  }

  reasons.push('quality gate status could not be read from SonarQube');
  return { exitCode: 2, revisionVerified: true, verdict: UNVERIFIED, reasons };
}

export function collectWarnings({ selection, gate, gateAttributed }) {
  const warnings = [];
  if (!selection.matched && gate.status === 'OK' && gate.conditionCount === 0) {
    warnings.push(
      'SonarQube answered OK for this pull request with no conditions and no matching analysis; that is a placeholder, not a pass',
    );
  }
  if (!selection.matched && selection.latestRecorded) {
    warnings.push(
      `newest analysis on record is ${selection.latestRecorded.revision ?? 'unknown revision'} from ${selection.latestRecorded.date}; it is not the merge request head`,
    );
  }
  if (gateAttributed === false && gate.status) {
    warnings.push('quality gate values are project-level context and are not attributable to this merge request head');
  }
  return warnings;
}

export function buildReport({ iid, credential, expectedHead, selection, gate, findings, duplicationPercent }) {
  const gateAttributed = Boolean(selection.matched && gate.attributed === true);
  const decision = decideOutcome({ expectedHead, selection, gate });
  const warnings = collectWarnings({ selection, gate, gateAttributed });

  return {
    mergeRequestIid: iid,
    organization: SONAR_ORG,
    projectKey: SONAR_PROJECT_KEY,
    credentialSource: credential.tokenSource,
    expectedHead,
    analyzedRevision: {
      status: selection.matched ? 'MATCHED' : UNVERIFIED,
      sha: selection.matched?.revision ?? null,
      date: selection.matched?.date ?? null,
    },
    revisionVerified: decision.revisionVerified,
    qualityGate: {
      status: gate.status ?? UNVERIFIED,
      pullRequest: gate.pullRequest,
      attributedToMergeRequestHead: gateAttributed,
      failingConditions: gate.failing,
    },
    newCodeFindings: {
      // Without an attributed analysis an empty list means "nothing analysed",
      // never "nothing found".
      status: gateAttributed ? 'REPORTED' : selection.matched ? 'PROJECT_CONTEXT' : UNVERIFIED,
      total: findings.length,
      items: findings,
    },
    // The duplication measure is project level, so it is only attributed to the
    // merge request when an analysis of its head exists.
    newCodeDuplication: {
      percent: duplicationPercent,
      status: gateAttributed ? 'REPORTED' : selection.matched ? 'PROJECT_CONTEXT' : UNVERIFIED,
    },
    analysisLink: analysisLink(SONAR_PROJECT_KEY),
    verdict: decision.verdict,
    exitCode: decision.exitCode,
    reasons: decision.reasons,
    warnings,
  };
}

export function formatTextReport(report) {
  const lines = [];
  lines.push(`SonarQube PR status — MR !${report.mergeRequestIid}`);
  lines.push(`  organization/project  ${report.organization}/${report.projectKey}`);
  lines.push(`  credential source     ${report.credentialSource ?? 'none'}`);
  lines.push(`  expected head SHA     ${report.expectedHead.sha ?? UNVERIFIED} (${report.expectedHead.source})`);
  lines.push(`  analyzed revision     ${report.analyzedRevision.sha ?? UNVERIFIED}${report.analyzedRevision.date ? ` from ${report.analyzedRevision.date}` : ''}`);
  lines.push(`  quality gate          ${report.qualityGate.status}${report.qualityGate.attributedToMergeRequestHead ? '' : ' (not attributed to this MR head)'}`);

  for (const condition of report.qualityGate.failingConditions) {
    lines.push(`      FAIL ${condition.metric}: ${condition.actualValue} vs threshold ${condition.threshold}`);
  }

  lines.push(`  new-code findings     ${report.newCodeFindings.total} (${report.newCodeFindings.status})`);
  for (const item of report.newCodeFindings.items) {
    lines.push(`      ${item.severity} ${item.rule} ${item.file ?? '<unknown file>'}:${item.line ?? '-'} ${item.message ?? ''}`.trimEnd());
  }

  lines.push(`  new-code duplication  ${report.newCodeDuplication.percent ?? UNVERIFIED} (${report.newCodeDuplication.status})`);
  lines.push(`  analysis link         ${report.analysisLink}`);
  lines.push(`  verdict               ${report.verdict} (exit ${report.exitCode})`);

  for (const reason of report.reasons) lines.push(`  reason                ${reason}`);
  for (const warning of report.warnings) lines.push(`  warning               ${warning}`);

  return lines.join('\n');
}

// ── orchestration ───────────────────────────────────────────────────────────

// A failure is still a report: it names what is known and stays honest about
// everything that is not. The credential source is a variable name, never a value.
export function renderFailureReport(iid, { reason, tokenSource }) {
  return [
    `SonarQube PR status — MR !${iid}`,
    `  credential source     ${tokenSource ?? 'none'}`,
    `  expected head SHA     ${UNVERIFIED}`,
    `  analyzed revision     ${UNVERIFIED}`,
    `  quality gate          ${UNVERIFIED}`,
    `  verdict               ${UNVERIFIED} (exit 2)`,
    `  reason                ${reason}`,
  ].join('\n');
}

export async function runDiagnostic(iid, deps) {
  const { env, runner, command, gitCommand, timeoutMs, fetchImpl } = deps;
  const secrets = [];
  const credential = resolveSonarCredential(env);
  if (credential.token) secrets.push(credential.token);

  if (!credential.token) {
    return {
      exitCode: 2,
      error: 'no SonarQube credential is available',
      output: renderFailureReport(iid, {
        reason: 'no SonarQube credential is available; set SONARQUBE_CLI_TOKEN with SONARQUBE_CLI_ORG (or the SONARQUBE_TOKEN/SONARQUBE_ORG alias pair) in the environment',
        tokenSource: null,
      }),
    };
  }

  const expectedHead = await resolveExpectedHead(iid, { env, runner, command: gitCommand, timeoutMs, fetchImpl });
  const childEnv = buildChildEnv(env, credential);
  const sonar = { runner, env: childEnv, command, timeoutMs, secrets };

  const gatePayload = runSonarJson(
    ['qg', 'status', '--project', SONAR_PROJECT_KEY, '--pull-request', String(iid), '--format', 'json'],
    sonar,
  );
  const analysesPayload = runSonarJson(['api', 'get', analysisSearchEndpoint(SONAR_PROJECT_KEY)], sonar);
  const measuresPayload = runSonarJson(['api', 'get', measuresEndpoint(SONAR_PROJECT_KEY)], sonar);
  const issuesPayload = runSonarJson(
    [
      'list', 'issues',
      '--project', SONAR_PROJECT_KEY,
      '--pull-request', String(iid),
      '--new-code',
      '--format', 'json',
    ],
    sonar,
  );

  const selection = selectAnalysisForHead(analysesPayload, expectedHead.sha);
  const report = buildReport({
    iid,
    credential,
    expectedHead,
    selection,
    gate: normalizeQualityGate(gatePayload, iid),
    findings: summarizeNewCodeIssues(issuesPayload, SONAR_PROJECT_KEY),
    duplicationPercent: readNewCodeDuplication(measuresPayload),
  });

  return { exitCode: report.exitCode, report, output: redact(formatTextReport(report), secrets) };
}

export async function main(argv, overrides = {}) {
  const env = overrides.env ?? process.env;
  const timeoutMs = Number(env.SONAR_CLI_TIMEOUT_MS) > 0 ? Number(env.SONAR_CLI_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  const deps = {
    env,
    runner: overrides.runner ?? defaultRunner,
    command: env.SONAR_BIN || 'sonar',
    gitCommand: env.GIT_BIN || 'git',
    timeoutMs,
    fetchImpl: overrides.fetchImpl ?? globalThis.fetch,
  };

  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    return { exitCode: 2, error: error.message, output: redact(error.message, [env.SONARQUBE_CLI_TOKEN, env.SONARQUBE_TOKEN].filter(Boolean)) };
  }

  try {
    return await runDiagnostic(parsed.iid, deps);
  } catch (error) {
    const secrets = [env.SONARQUBE_CLI_TOKEN, env.SONARQUBE_TOKEN, env.GITLAB_API_TOKEN, env.GITLAB_TOKEN].filter(Boolean);
    return {
      exitCode: 2,
      error: redact(error.message, secrets),
      output: redact(
        renderFailureReport(parsed.iid, {
          reason: error.message,
          tokenSource: resolveSonarCredential(env).tokenSource,
        }),
        secrets,
      ),
    };
  }
}

// `--json` always produces exactly one JSON object, including on failure, so a
// consumer never has to parse an empty or mixed stream.
export function buildJsonPayload(result) {
  if (result.report) return result.report;
  return {
    verdict: UNVERIFIED,
    exitCode: result.exitCode ?? 2,
    revisionVerified: false,
    error: result.error ?? 'the diagnostic could not be completed',
  };
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const result = await main(process.argv.slice(2));
  const wantsJson = process.argv.slice(2).includes('--json');

  if (wantsJson) {
    process.stdout.write(`${JSON.stringify(buildJsonPayload(result), null, 2)}\n`);
  } else if (result.report) {
    process.stdout.write(`${result.output}\n`);
  } else {
    process.stderr.write(`${result.output}\n`);
  }
  process.exitCode = result.exitCode;
}
