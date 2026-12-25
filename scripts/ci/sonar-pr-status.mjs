#!/usr/bin/env node
// Read-only SonarQube Cloud review diagnostic. This command never starts an analysis.
// `pnpm sonar:pr <iid>` reads Cloud's documented Web API with Node's native fetch.

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const SONAR_ORG = 'gymtracksaas';
export const SONAR_PROJECT_KEY = 'gymtracksaas_gymsas';
export const SONAR_SERVER = 'https://sonarcloud.io';
export const GITHUB_REPOSITORY = 'gymtracksaas/gymsas';
const GITHUB_API = 'https://api.github.com';
const PAGE_SIZE = 500;
const REQUEST_TIMEOUT_MS = 30000;
const DEPENDABOT = 'dependabot[bot]';
const ANONYMOUS = 'anonymous public API';
export const UNVERIFIED = 'UNVERIFIED';

export function parseArgs(argv) {
  if (argv.length !== 1 || !/^[1-9][0-9]*$/.test(argv[0]) || !Number.isSafeInteger(Number(argv[0]))) {
    throw new Error('usage: pnpm sonar:pr <pull-request-number>');
  }
  return Number(argv[0]);
}

// Parse only supported assignment lines. This is data parsing, never shell evaluation.
export function parseCredentialFile(text) {
  const values = {};
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?(SONARQUBE_CLI_TOKEN|SONARQUBE_CLI_ORG|SONARQUBE_TOKEN|SONARQUBE_ORG)\s*=/.exec(rawLine);
    if (!match) continue;
    let value = rawLine.slice(match[0].length).trim();
    if (/[\r\u2028\u2029]/.test(value)) continue;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      const commentStart = value.search(/\s#/);
      if (commentStart !== -1) value = value.slice(0, commentStart).trimEnd();
    }
    values[match[1]] = value;
  }
  return values;
}

export function resolveSonarCredential(env, fileValues = {}) {
  const pick = (primary, alias) => env[primary] || env[alias] || fileValues[primary] || fileValues[alias] || null;
  const token = pick('SONARQUBE_CLI_TOKEN', 'SONARQUBE_TOKEN');
  const org = env.SONARQUBE_CLI_ORG || env.SONARQUBE_ORG || fileValues.SONARQUBE_CLI_ORG || fileValues.SONARQUBE_ORG || null;
  const tokenSource = env.SONARQUBE_CLI_TOKEN ? 'SONARQUBE_CLI_TOKEN'
    : env.SONARQUBE_TOKEN ? 'SONARQUBE_TOKEN (legacy alias)'
      : fileValues.SONARQUBE_CLI_TOKEN ? '.config/sonar/sonarqube.env'
        : fileValues.SONARQUBE_TOKEN ? '.config/sonar/sonarqube.env (legacy alias)' : null;
  return { token, org, tokenSource };
}

export function redact(text, secrets = []) {
  let output = String(text ?? '');
  for (const secret of secrets) if (secret) output = output.split(secret).join('[REDACTED]');
  return output
    .replace(/(?<![a-z\d+.-])([\d+.-]*[a-z][a-z\d+.-]*:\/\/)[^/\s:@]+:[^/\s:@]+@/gi, '$1[REDACTED]:[REDACTED]@')
    .replace(/(authorization\s*:\s*(?:bearer\s+)?)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/\b(token|private[-_]?token|password|secret|api[-_]?key)\b(\s*[=:]\s*)([^&\s"',}]+)/gi, '$1$2[REDACTED]');
}

export function pullRequestsUrl() {
  return `${SONAR_SERVER}/api/project_pull_requests/list?project=${encodeURIComponent(SONAR_PROJECT_KEY)}`;
}

export function issuesUrl(iid, page, organization = SONAR_ORG) {
  const query = new URLSearchParams({
    organization,
    componentKeys: SONAR_PROJECT_KEY,
    pullRequest: String(iid),
    issueStatuses: 'OPEN,CONFIRMED',
    p: String(page),
    ps: String(PAGE_SIZE),
  });
  return `${SONAR_SERVER}/api/issues/search?${query}`;
}

function hotspotsUrl(iid, page) {
  const query = new URLSearchParams({
    projectKey: SONAR_PROJECT_KEY,
    pullRequest: String(iid),
    status: 'TO_REVIEW',
    p: String(page),
    ps: String(PAGE_SIZE),
  });
  return `${SONAR_SERVER}/api/hotspots/search?${query}`;
}

function gateConditionsUrl(iid) {
  const query = new URLSearchParams({ projectKey: SONAR_PROJECT_KEY, pullRequest: String(iid) });
  return `${SONAR_SERVER}/api/qualitygates/project_status?${query}`;
}

export function selectPullRequest(payload, iid) {
  return (Array.isArray(payload?.pullRequests) ? payload.pullRequests : [])
    .find((entry) => String(entry?.key) === String(iid)) ?? null;
}

function componentsByKey(payload) {
  return new Map((Array.isArray(payload?.components) ? payload.components : [])
    .filter((component) => typeof component?.key === 'string')
    .map((component) => [component.key, component]));
}

function findingFile(entry, components, projectKey) {
  const component = components.get(entry?.component);
  return component?.path ?? component?.longName
    ?? (typeof entry?.component === 'string' && entry.component.startsWith(`${projectKey}:`) ? entry.component.slice(projectKey.length + 1) : entry?.component ?? null);
}

function summarizeHotspots(payload, projectKey = SONAR_PROJECT_KEY) {
  const components = componentsByKey(payload);
  return (Array.isArray(payload?.hotspots) ? payload.hotspots : []).map((hotspot) => ({
    probability: hotspot?.vulnerabilityProbability ?? null,
    category: hotspot?.securityCategory ?? null,
    rule: hotspot?.ruleKey ?? null,
    file: findingFile(hotspot, components, projectKey),
    line: hotspot?.line ?? hotspot?.textRange?.startLine ?? null,
    message: hotspot?.message ?? null,
  }));
}

function failedGateConditions(payload) {
  const conditions = payload?.projectStatus?.conditions;
  return (Array.isArray(conditions) ? conditions : [])
    .filter((condition) => condition?.status === 'ERROR')
    .map((condition) => ({
      metric: condition.metricKey ?? null,
      actual: condition.actualValue ?? null,
      comparator: condition.comparator ?? null,
      threshold: condition.errorThreshold ?? null,
    }));
}

export function summarizeIssues(payload, projectKey = SONAR_PROJECT_KEY) {
  const components = componentsByKey(payload);
  return (Array.isArray(payload?.issues) ? payload.issues : []).map((issue) => {
    return {
      severity: issue?.severity ?? null,
      impacts: Array.isArray(issue?.impacts) ? issue.impacts.map((impact) => ({
        softwareQuality: impact?.softwareQuality ?? null,
        severity: impact?.severity ?? null,
      })) : [],
      rule: issue?.rule ?? null,
      file: findingFile(issue, components, projectKey),
      line: issue?.line ?? issue?.textRange?.startLine ?? null,
      message: issue?.message ?? null,
    };
  });
}

function isSha(value) { return typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value); }

function readLocalMrRef(iid, runner = spawnSync) {
  const ref = `refs/pull/${iid}/head`;
  const result = runner('git', ['rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8', timeout: 5000, shell: false });
  const sha = result?.status === 0 ? String(result.stdout ?? '').trim() : '';
  return isSha(sha) ? { sha: sha.toLowerCase(), verified: false, source: 'local ref (provisional; may be stale)' } : { sha: null, verified: false, source: 'unavailable' };
}

async function githubGet(url, token, fetchImpl) {
  const headers = { accept: 'application/vnd.github+json' };
  const request = (extra = {}) => fetchImpl(url, { headers: { ...headers, ...extra }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!token) return request();
  const response = await request({ authorization: `Bearer ${token}` });
  return response.status === 401 ? request() : response;
}

async function getGitHubHead(iid, env, fetchImpl) {
  const unavailable = (reason) => ({ sha: null, reason });
  try {
    const response = await githubGet(`${GITHUB_API}/repos/${GITHUB_REPOSITORY}/pulls/${iid}`, env.GITHUB_TOKEN || env.GH_TOKEN, fetchImpl);
    if (!response.ok) return unavailable(`GitHub API returned HTTP ${response.status}`);
    const body = await response.json();
    if (Number(body?.number) !== iid || body?.base?.repo?.full_name !== GITHUB_REPOSITORY
      || typeof body?.base?.ref !== 'string' || !isSha(body?.head?.sha)) {
      return unavailable(`GitHub did not return pull request ${iid} of ${GITHUB_REPOSITORY}`);
    }
    if (body.state !== 'open') return unavailable(`pull request ${iid} is ${body.state ?? 'not open'}`);
    return {
      sha: body.head.sha.toLowerCase(),
      verified: true,
      source: `GitHub current open pull request API (base ${body.base.ref})`,
      base: body.base.ref,
      scanSkipped: scanSkipReason(body),
    };
  } catch { return unavailable('GitHub API is unavailable'); }
}

function scanSkipReason(body) {
  if (body.base.ref !== 'develop') return `the Sonar workflow scans pull requests into develop only, and this one targets ${body.base.ref}`;
  if (body.user?.login === DEPENDABOT) return 'the Sonar workflow skips Dependabot pull requests';
  if (body.head.repo?.full_name !== GITHUB_REPOSITORY) return 'the Sonar workflow skips fork pull requests';
  return null;
}

function createSonarReader(credential, fetchImpl) {
  let access = ANONYMOUS;
  const request = async (url, token) => {
    try {
      return await fetchImpl(url, {
        headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new Error('SonarQube Cloud API is unavailable (network request failed)');
    }
  };
  return {
    access: () => access,
    async get(url) {
      let response = await request(url);
      if ((response.status === 401 || response.status === 403) && credential.token) {
        response = await request(url, credential.token);
        if (response.ok) access = `credential from ${credential.tokenSource}`;
      }
      if (response.status === 401 || response.status === 403) {
        throw new Error(`SonarQube Cloud rejected access with HTTP ${response.status}; ${credential.token
          ? 'check token validity and project Browse permission'
          : 'the project may no longer be public, so set a read-only SONARQUBE_CLI_TOKEN'}`);
      }
      if (!response.ok) throw new Error(`SonarQube Cloud API returned HTTP ${response.status}`);
      try { return await response.json(); } catch { throw new Error('SonarQube Cloud returned a non-JSON API response'); }
    },
  };
}

async function fetchAllPages(reader, urlForPage, listName) {
  const entries = [];
  const components = new Map();
  let page = 1;
  let totalPages = 1;
  do {
    const payload = await reader.get(urlForPage(page));
    const pageItems = Array.isArray(payload?.[listName]) ? payload[listName] : null;
    if (!pageItems) throw new Error(`SonarQube ${listName} response did not contain the documented ${listName} list`);
    entries.push(...pageItems);
    for (const component of Array.isArray(payload.components) ? payload.components : []) {
      if (typeof component?.key === 'string') components.set(component.key, component);
    }
    const paging = payload.paging;
    if (Number.isFinite(paging?.total) && Number.isFinite(paging?.pageSize) && paging.pageSize > 0) {
      totalPages = Math.ceil(paging.total / paging.pageSize);
    } else if (Number.isFinite(payload.total) && Number.isFinite(payload.ps) && payload.ps > 0) {
      totalPages = Math.ceil(payload.total / payload.ps);
    } else {
      totalPages = pageItems.length < PAGE_SIZE ? page : page + 1;
    }
    page += 1;
    if (page > 1000) throw new Error(`SonarQube ${listName} pagination exceeded the safety limit`);
  } while (page <= totalPages);
  return { [listName]: entries, components: [...components.values()] };
}

function classifyAnalysis({ head, pullRequest, apiError }) {
  if (apiError) return { status: 'UNAVAILABLE', limitation: 'SonarQube Cloud could not be read, so nothing is known about this pull request' };
  if (!head?.verified) {
    return { status: UNVERIFIED, limitation: `GitHub current pull request head could not be verified${head?.reason ? ` (${head.reason})` : ''}; local refs are provisional` };
  }
  if (head.scanSkipped) return { status: 'INELIGIBLE', limitation: `${head.scanSkipped}; any existing SonarQube record does not count` };
  if (!pullRequest) {
    return { status: 'MISSING', limitation: 'SonarQube Cloud has no pull-request analysis record for this MR; the scan may still be running or may have failed, so check the Sonar workflow run' };
  }
  const revision = pullRequest.commit?.sha;
  if (!isSha(revision)) return { status: UNVERIFIED, limitation: 'SonarQube pull-request record omitted commit.sha, so its revision cannot be verified' };
  if (revision.toLowerCase() !== head.sha) {
    return { status: 'STALE', limitation: `SonarQube MR analysis is for ${revision}, while GitHub reports ${head.sha}; wait for the Sonar run on the current head or rerun it` };
  }
  const targets = [pullRequest.target, pullRequest.base];
  if (targets.some((target) => target !== head.base)) {
    return { status: 'WRONG_TARGET', limitation: `SonarQube compared this commit with ${targets.map((target) => target ?? 'an unknown branch').join(' / ')}, while the pull request targets ${head.base}; rerun the Sonar workflow` };
  }
  return { status: 'VERIFIED', limitation: null };
}

export function buildReport({ iid, access, head, pullRequest, analysis, findings, issuesError, hotspots, hotspotsError, conditions, apiError }) {
  const { status: scopeStatus, limitation } = analysis;
  const gateStatus = pullRequest?.status?.qualityGateStatus ?? UNVERIFIED;
  const qualityGateAttribution = pullRequest?.status?.qualityGateStatus
    ? (scopeStatus === 'VERIFIED' ? 'MR_RECORD' : scopeStatus === 'STALE' ? 'STALE_MR_RECORD' : 'UNATTRIBUTED_MR_RECORD') : UNVERIFIED;
  const issuesScopeLabel = `MR_FILTERED !${iid} (revision freshness: ${scopeStatus})`;
  const issuesScope = findings ? issuesScopeLabel : UNVERIFIED;
  return {
    mergeRequestIid: iid,
    organization: SONAR_ORG,
    projectKey: SONAR_PROJECT_KEY,
    access,
    currentHead: { sha: head?.sha ?? null, verified: head?.verified === true, source: head?.source ?? 'unavailable' },
    analysis: {
      status: scopeStatus,
      revision: pullRequest?.commit?.sha ?? null,
      target: pullRequest?.target ?? null,
      date: pullRequest?.analysisDate ?? null,
      scope: pullRequest ? `SonarQube pull request !${iid}` : 'unavailable',
      limitation,
    },
    qualityGate: {
      status: gateStatus,
      scope: qualityGateAttribution,
      failedConditions: conditions ?? [],
    },
    issues: { scope: issuesScope, total: findings?.length ?? null, items: findings ?? [], error: issuesError ?? null },
    hotspots: { scope: hotspots ? issuesScopeLabel : UNVERIFIED, total: hotspots?.length ?? null, items: hotspots ?? [], error: hotspotsError ?? null },
    links: {
      analysis: `${SONAR_SERVER}/summary/new_code?id=${encodeURIComponent(SONAR_PROJECT_KEY)}&pullRequest=${encodeURIComponent(String(iid))}`,
      issues: `${SONAR_SERVER}/project/issues?id=${encodeURIComponent(SONAR_PROJECT_KEY)}&pullRequest=${encodeURIComponent(String(iid))}`,
      hotspots: `${SONAR_SERVER}/project/security_hotspots?id=${encodeURIComponent(SONAR_PROJECT_KEY)}&pullRequest=${encodeURIComponent(String(iid))}`,
    },
    verdict: scopeStatus === 'VERIFIED' && qualityGateAttribution === 'MR_RECORD'
      ? (gateStatus === 'OK' ? 'PASS' : gateStatus === 'ERROR' ? 'FAIL' : UNVERIFIED)
      : UNVERIFIED,
    apiError: apiError ?? null,
  };
}

export function formatReport(report) {
  const lines = [
    `SonarQube Cloud diagnostics — MR !${report.mergeRequestIid}`,
    `  organization/project  ${report.organization}/${report.projectKey}`,
    `  current GitHub head    ${report.currentHead.sha ?? UNVERIFIED} (${report.currentHead.verified ? 'verified' : report.currentHead.source})`,
    `  analysis               ${report.analysis.status}${report.analysis.revision ? ` — ${report.analysis.revision}` : ''}${report.analysis.date ? ` at ${report.analysis.date}` : ''}`,
    `  analysis scope         ${report.analysis.scope}`,
    `  quality gate           ${report.qualityGate.status} (${report.qualityGate.scope})`,
    `  access                 ${report.access}`,
    `  issues                 ${report.issues.total ?? UNVERIFIED} (${report.issues.scope})`,
    `  security hotspots      ${report.hotspots.total ?? UNVERIFIED} to review (${report.hotspots.scope})`,
    `  analysis link          ${report.links.analysis}`,
    `  issues link            ${report.links.issues}`,
    `  hotspots link          ${report.links.hotspots}`,
    `  verdict                ${report.verdict}`,
  ];
  if (report.analysis.limitation) lines.push(`  limitation             ${report.analysis.limitation}`);
  if (report.apiError) lines.push(`  error                  ${report.apiError}`);
  if (report.issues.error) lines.push(`  issue retrieval        ${report.issues.error}`);
  if (report.hotspots.error) lines.push(`  hotspot retrieval      ${report.hotspots.error}`);
  for (const condition of report.qualityGate.failedConditions) {
    lines.push(`  - gate failed | ${condition.metric} is ${condition.actual ?? 'unknown'} (fails when ${condition.comparator ?? ''} ${condition.threshold ?? 'unknown'})`);
  }
  for (const issue of report.issues.items) {
    const impact = issue.impacts.map((entry) => `${entry.softwareQuality ?? 'quality'} ${entry.severity ?? ''}`.trim()).join(', ');
    lines.push(`  - ${issue.severity ?? (impact || 'unknown')} | ${issue.rule ?? 'unknown rule'} | ${issue.file ?? 'unknown file'}:${issue.line ?? '?'} | ${issue.message ?? ''}`);
  }
  for (const hotspot of report.hotspots.items) {
    lines.push(`  - hotspot ${hotspot.probability ?? 'unknown'} | ${hotspot.rule ?? hotspot.category ?? 'unknown rule'} | ${hotspot.file ?? 'unknown file'}:${hotspot.line ?? '?'} | ${hotspot.message ?? ''}`);
  }
  return lines.join('\n');
}

function readCredentialFile(repoRoot) {
  try { return parseCredentialFile(readFileSync(`${repoRoot}/.config/sonar/sonarqube.env`, 'utf8')); } catch { return {}; }
}

async function readPullRequests(reader) {
  const payload = await reader.get(pullRequestsUrl());
  if (!Array.isArray(payload?.pullRequests)) throw new Error('SonarQube pull request response did not contain the documented pullRequests list');
  return payload;
}

async function settle(promise) {
  try { return { value: await promise, error: null }; }
  catch (caught) { return { value: null, error: caught instanceof Error ? caught.message : 'SonarQube Cloud API request failed' }; }
}

export async function runDiagnostic(iid, deps = {}) {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const fileValues = deps.fileValues ?? readCredentialFile(deps.repoRoot ?? process.cwd());
  const credential = resolveSonarCredential(env, fileValues);
  const secrets = [credential.token, env.GITHUB_TOKEN, env.GH_TOKEN];
  const foreignOrg = Boolean(credential.org) && ![SONAR_ORG, 'PASTE_ORGANIZATION_KEY_HERE'].includes(credential.org);
  const reader = createSonarReader(foreignOrg ? { token: null, tokenSource: null } : credential, fetchImpl);

  const [remoteHead, pullResult] = await Promise.all([
    getGitHubHead(iid, env, fetchImpl),
    settle(readPullRequests(reader)),
  ]);
  const head = remoteHead.verified ? remoteHead : { ...readLocalMrRef(iid, deps.runner), reason: remoteHead.reason };
  const pullRequest = selectPullRequest(pullResult.value, iid);
  const none = { value: null, error: null };
  const analysis = classifyAnalysis({ head, pullRequest, apiError: pullResult.error });
  const gateFailed = analysis.status === 'VERIFIED' && pullRequest.status?.qualityGateStatus === 'ERROR';
  const [issues, hotspots, conditions] = pullRequest ? await Promise.all([
    settle(fetchAllPages(reader, (page) => issuesUrl(iid, page), 'issues')),
    settle(fetchAllPages(reader, (page) => hotspotsUrl(iid, page), 'hotspots')),
    gateFailed ? settle(reader.get(gateConditionsUrl(iid))) : none,
  ]) : [none, none, none];
  const report = buildReport({
    iid,
    access: foreignOrg && reader.access() === ANONYMOUS ? `${ANONYMOUS}; ignored a credential for another organization` : reader.access(),
    head,
    pullRequest,
    analysis,
    findings: issues.value && summarizeIssues(issues.value),
    issuesError: issues.error,
    hotspots: hotspots.value && summarizeHotspots(hotspots.value),
    hotspotsError: hotspots.error,
    conditions: conditions.value && failedGateConditions(conditions.value),
    apiError: pullResult.error,
  });
  const output = redact(formatReport(report), secrets);
  return { exitCode: report.verdict === 'PASS' ? 0 : report.verdict === 'FAIL' ? 1 : 2, report, output };
}

export async function main(argv, overrides = {}) {
  const env = overrides.env ?? process.env;
  let iid;
  try { iid = parseArgs(argv); }
  catch (error) { return { exitCode: 2, error: error.message, output: error.message }; }
  try { return await runDiagnostic(iid, { ...overrides, env }); }
  catch (error) {
    const credential = resolveSonarCredential(env, overrides.fileValues ?? {});
    return { exitCode: 2, error: error.message, output: redact(`SonarQube Cloud diagnostics — MR !${iid}\n  verdict            ${UNVERIFIED}\n  error              ${error.message}`, [credential.token, env.GITHUB_TOKEN, env.GH_TOKEN]) };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await main(process.argv.slice(2));
  process.stdout.write(`${result.output}\n`);
  process.exitCode = result.exitCode;
}
