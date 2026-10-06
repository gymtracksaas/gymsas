#!/usr/bin/env node
// Read-only SonarQube Cloud review diagnostic. This command never starts an analysis.
// `pnpm sonar:pr <iid>` reads Cloud's documented Web API with Node's native fetch.

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const SONAR_ORG = 'trackgym101';
export const SONAR_PROJECT_KEY = 'trackgym101_gymsas';
export const SONAR_SERVER = 'https://sonarcloud.io';
export const GITLAB_PROJECT_PATH = 'trackgym101/gymsas';
const GITLAB_API = 'https://gitlab.com/api/v4';
const PAGE_SIZE = 500;
const REQUEST_TIMEOUT_MS = 30000;
export const UNVERIFIED = 'UNVERIFIED';

export function parseArgs(argv) {
  if (argv.length !== 1 || !/^[1-9][0-9]*$/.test(argv[0]) || !Number.isSafeInteger(Number(argv[0]))) {
    throw new Error('usage: pnpm sonar:pr <merge-request-iid>');
  }
  return Number(argv[0]);
}

// Parse only supported assignment lines. This is data parsing, never shell evaluation.
export function parseCredentialFile(text) {
  const values = {};
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?(SONARQUBE_CLI_TOKEN|SONARQUBE_CLI_ORG|SONARQUBE_TOKEN|SONARQUBE_ORG)\s*=\s*(.*?)\s*$/.exec(rawLine);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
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
    .replace(/([a-z][a-z\d+.-]*:\/\/)[^/\s:@]+:[^/\s:@]+@/gi, '$1[REDACTED]:[REDACTED]@')
    .replace(/(authorization\s*:\s*(?:bearer\s+)?)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/\b(token|private[-_]?token|password|secret|api[-_]?key)\b(\s*[=:]\s*)([^&\s"',}]+)/gi, '$1$2[REDACTED]');
}

export function analysisSearchUrl() {
  return `${SONAR_SERVER}/api/project_analyses/search?project=${encodeURIComponent(SONAR_PROJECT_KEY)}&ps=${PAGE_SIZE}`;
}

export function pullRequestsUrl() {
  return `${SONAR_SERVER}/api/project_pull_requests/list?project=${encodeURIComponent(SONAR_PROJECT_KEY)}`;
}

export function issuesUrl(iid, page, organization = SONAR_ORG) {
  const query = new URLSearchParams({
    organization,
    pullRequest: String(iid),
    p: String(page),
    ps: String(PAGE_SIZE),
  });
  return `${SONAR_SERVER}/api/issues/search?${query}`;
}

export function selectPullRequest(payload, iid) {
  return (Array.isArray(payload?.pullRequests) ? payload.pullRequests : [])
    .find((entry) => String(entry?.key) === String(iid)) ?? null;
}

export function selectCurrentAnalysis(analyses, sha) {
  if (!isSha(sha)) return null;
  const matched = (Array.isArray(analyses) ? analyses : [])
    .filter((entry) => isSha(entry?.revision) && entry.revision.toLowerCase() === sha.toLowerCase())
    .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')))[0];
  return matched ?? null;
}

export function summarizeIssues(payload, projectKey = SONAR_PROJECT_KEY) {
  const components = new Map((Array.isArray(payload?.components) ? payload.components : [])
    .filter((component) => typeof component?.key === 'string')
    .map((component) => [component.key, component]));
  return (Array.isArray(payload?.issues) ? payload.issues : []).map((issue) => {
    const component = components.get(issue?.component);
    return {
      severity: issue?.severity ?? null,
      impacts: Array.isArray(issue?.impacts) ? issue.impacts.map((impact) => ({
        softwareQuality: impact?.softwareQuality ?? null,
        severity: impact?.severity ?? null,
      })) : [],
      rule: issue?.rule ?? null,
      file: component?.path ?? component?.longName ?? (typeof issue?.component === 'string' && issue.component.startsWith(`${projectKey}:`) ? issue.component.slice(projectKey.length + 1) : issue?.component ?? null),
      line: issue?.line ?? issue?.textRange?.startLine ?? null,
      message: issue?.message ?? null,
    };
  });
}

function isSha(value) { return typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value); }

function readLocalMrRef(iid, runner = spawnSync) {
  const ref = `refs/remotes/origin/merge-requests/${iid}/head`;
  const result = runner('git', ['rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8', timeout: 5000, shell: false });
  const sha = result?.status === 0 ? String(result.stdout ?? '').trim() : '';
  return isSha(sha) ? { sha: sha.toLowerCase(), verified: false, source: 'local ref (provisional; may be stale)' } : { sha: null, verified: false, source: 'unavailable' };
}

async function getGitLabHead(iid, env, fetchImpl) {
  const token = env.GITLAB_API_TOKEN || env.GITLAB_TOKEN;
  if (!token) return null;
  try {
    const url = `${(env.GITLAB_API_URL || GITLAB_API).replace(/\/+$/, '')}/projects/${encodeURIComponent(GITLAB_PROJECT_PATH)}/merge_requests/${iid}`;
    const response = await fetchImpl(url, { headers: { 'PRIVATE-TOKEN': token, accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) return null;
    const body = await response.json();
    return isSha(body?.sha) ? { sha: body.sha.toLowerCase(), verified: true, source: 'GitLab current MR API' } : null;
  } catch { return null; }
}

async function sonarGet(url, token, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error('SonarQube Cloud API is unavailable (network request failed)');
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(`SonarQube Cloud rejected access with HTTP ${response.status}; check token validity and project Browse permission`);
  }
  if (!response.ok) throw new Error(`SonarQube Cloud API returned HTTP ${response.status}`);
  try { return await response.json(); } catch { throw new Error('SonarQube Cloud returned a non-JSON API response'); }
}

async function fetchAllIssues(iid, token, fetchImpl, organization) {
  const issues = [];
  let page = 1;
  let totalPages = 1;
  do {
    const payload = await sonarGet(issuesUrl(iid, page, organization), token, fetchImpl);
    const pageItems = Array.isArray(payload?.issues) ? payload.issues : null;
    if (!pageItems) throw new Error('SonarQube issues response did not contain the documented issues list');
    issues.push(...pageItems);
    const paging = payload.paging;
    if (Number.isFinite(paging?.total) && Number.isFinite(paging?.pageSize) && paging.pageSize > 0) {
      totalPages = Math.ceil(paging.total / paging.pageSize);
    } else if (Number.isFinite(payload.total) && Number.isFinite(payload.ps) && payload.ps > 0) {
      totalPages = Math.ceil(payload.total / payload.ps);
    } else {
      totalPages = pageItems.length < PAGE_SIZE ? page : page + 1;
    }
    page += 1;
    if (page > 1000) throw new Error('SonarQube issue pagination exceeded the safety limit');
  } while (page <= totalPages);
  return issues;
}

export function buildReport({ iid, credential, head, pullRequest, currentAnalysis, gate, findings, issuesError, apiError }) {
  const sameRevision = Boolean(head?.verified && pullRequest && isSha(pullRequest?.commit?.sha)
    && pullRequest.commit.sha.toLowerCase() === head.sha.toLowerCase());
  const analysisMatches = Boolean(sameRevision && currentAnalysis && currentAnalysis.revision?.toLowerCase() === head.sha.toLowerCase());
  const gateStatus = gate?.projectStatus?.status ?? pullRequest?.status?.qualityGateStatus ?? UNVERIFIED;
  let scopeStatus;
  let limitation;
  if (!head?.verified) {
    scopeStatus = UNVERIFIED;
    limitation = 'GitLab current MR head could not be verified; local refs are provisional';
  } else if (!pullRequest) {
    scopeStatus = 'MISSING';
    limitation = 'SonarQube Cloud has no pull-request analysis record for this MR';
  } else if (!isSha(pullRequest?.commit?.sha)) {
    scopeStatus = UNVERIFIED;
    limitation = 'SonarQube pull-request record omitted commit.sha, so its revision cannot be verified';
  } else if (!sameRevision) {
    scopeStatus = 'STALE';
    limitation = `SonarQube MR analysis is for ${pullRequest.commit.sha}, while GitLab reports ${head.sha}`;
  } else if (!currentAnalysis) {
    scopeStatus = UNVERIFIED;
    limitation = 'SonarQube MR record matches the GitLab head, but the corresponding project analysis revision is absent';
  } else {
    scopeStatus = 'VERIFIED';
    limitation = null;
  }

  const qualityGateAttribution = analysisMatches && gate?.projectStatus?.status
    ? 'MATCHED_ANALYSIS'
    : pullRequest?.status?.qualityGateStatus ? (sameRevision ? 'MR_RECORD' : 'STALE_MR_RECORD') : UNVERIFIED;
  const issuesScope = findings ? `MR_FILTERED !${iid} (revision freshness: ${scopeStatus})` : UNVERIFIED;
  return {
    mergeRequestIid: iid,
    organization: SONAR_ORG,
    projectKey: SONAR_PROJECT_KEY,
    credentialSource: credential.tokenSource,
    currentHead: { sha: head?.sha ?? null, verified: head?.verified === true, source: head?.source ?? 'unavailable' },
    analysis: {
      status: scopeStatus,
      revision: pullRequest?.commit?.sha ?? currentAnalysis?.revision ?? null,
      date: pullRequest?.analysisDate ?? null,
      scope: pullRequest ? `SonarQube pull request !${iid}` : 'unavailable',
      limitation,
    },
    qualityGate: {
      status: gateStatus,
      scope: qualityGateAttribution,
    },
    issues: { scope: issuesScope, total: findings?.length ?? null, items: findings ?? [], error: issuesError ?? null },
    links: {
      analysis: `${SONAR_SERVER}/summary/new_code?id=${encodeURIComponent(SONAR_PROJECT_KEY)}&pullRequest=${encodeURIComponent(String(iid))}`,
      issues: `${SONAR_SERVER}/project/issues?id=${encodeURIComponent(SONAR_PROJECT_KEY)}&pullRequest=${encodeURIComponent(String(iid))}`,
    },
    verdict: scopeStatus === 'VERIFIED' && qualityGateAttribution === 'MATCHED_ANALYSIS'
      ? (gateStatus === 'OK' ? 'PASS' : gateStatus === 'ERROR' ? 'FAIL' : UNVERIFIED)
      : UNVERIFIED,
    apiError: apiError ?? null,
  };
}

export function formatReport(report) {
  const lines = [
    `SonarQube Cloud diagnostics — MR !${report.mergeRequestIid}`,
    `  organization/project  ${report.organization}/${report.projectKey}`,
    `  current GitLab head    ${report.currentHead.sha ?? UNVERIFIED} (${report.currentHead.verified ? 'verified' : report.currentHead.source})`,
    `  analysis               ${report.analysis.status}${report.analysis.revision ? ` — ${report.analysis.revision}` : ''}${report.analysis.date ? ` at ${report.analysis.date}` : ''}`,
    `  analysis scope         ${report.analysis.scope}`,
    `  quality gate           ${report.qualityGate.status} (${report.qualityGate.scope})`,
    `  issues                 ${report.issues.total ?? UNVERIFIED} (${report.issues.scope})`,
    `  analysis link          ${report.links.analysis}`,
    `  issues link            ${report.links.issues}`,
    `  verdict                ${report.verdict}`,
  ];
  if (report.analysis.limitation) lines.push(`  limitation             ${report.analysis.limitation}`);
  if (report.apiError) lines.push(`  error                  ${report.apiError}`);
  if (report.issues.error) lines.push(`  issue retrieval        ${report.issues.error}`);
  for (const issue of report.issues.items) {
    const impact = issue.impacts.map((entry) => `${entry.softwareQuality ?? 'quality'} ${entry.severity ?? ''}`.trim()).join(', ');
    lines.push(`  - ${issue.severity ?? (impact || 'unknown')} | ${issue.rule ?? 'unknown rule'} | ${issue.file ?? 'unknown file'}:${issue.line ?? '?'} | ${issue.message ?? ''}`);
  }
  return lines.join('\n');
}

function readCredentialFile(repoRoot) {
  try { return parseCredentialFile(readFileSync(`${repoRoot}/.config/sonar/sonarqube.env`, 'utf8')); } catch { return {}; }
}

export async function runDiagnostic(iid, deps = {}) {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const fileValues = deps.fileValues ?? readCredentialFile(deps.repoRoot ?? process.cwd());
  const credential = resolveSonarCredential(env, fileValues);
  const secrets = [credential.token, env.GITLAB_API_TOKEN, env.GITLAB_TOKEN];
  if (!credential.token) {
    return { exitCode: 2, output: `SonarQube Cloud diagnostics — MR !${iid}\n  error  missing authentication: set SONARQUBE_CLI_TOKEN or SONARQUBE_TOKEN, or use ignored .config/sonar/sonarqube.env` };
  }

  if (credential.org && credential.org !== SONAR_ORG && credential.org !== 'PASTE_ORGANIZATION_KEY_HERE') {
    return { exitCode: 2, output: `SonarQube Cloud diagnostics — MR !${iid}\n  organization/project  ${SONAR_ORG}/${SONAR_PROJECT_KEY}\n  error  configured organization is ${SONAR_ORG}; credential organization does not match` };
  }

  let remoteHead = null;
  let pullPayload = null;
  let analysisPayload = null;
  const [headResult, pullResult, analysisResult] = await Promise.allSettled([
    getGitLabHead(iid, env, fetchImpl),
    sonarGet(pullRequestsUrl(), credential.token, fetchImpl),
    sonarGet(analysisSearchUrl(), credential.token, fetchImpl),
  ]);
  if (headResult.status === 'fulfilled') remoteHead = headResult.value;
  if (pullResult.status === 'fulfilled') pullPayload = pullResult.value;
  if (analysisResult.status === 'fulfilled') analysisPayload = analysisResult.value;
  const requestError = [pullResult, analysisResult]
    .filter(result => result.status === 'rejected')
    .map(result => result.reason instanceof Error ? result.reason.message : 'SonarQube Cloud API request failed')
    .join('; ') || null;
  const head = remoteHead ?? readLocalMrRef(iid, deps.runner);
  let pullRequest = null;
  let currentAnalysis = null;
  let gate = null;
  let findings = null;
  let apiError = requestError;
  let issuesError = null;
  try {
    if (pullPayload) pullRequest = selectPullRequest(pullPayload, iid);
    if (analysisPayload) {
      const analyses = Array.isArray(analysisPayload?.analyses) ? analysisPayload.analyses : [];
      currentAnalysis = selectCurrentAnalysis(analyses, head?.sha);
    }
    if (remoteHead && pullRequest && pullRequest.commit?.sha?.toLowerCase() === remoteHead.sha.toLowerCase() && currentAnalysis?.key) {
      const url = new URL(`${SONAR_SERVER}/api/qualitygates/project_status`);
      url.searchParams.set('analysisId', currentAnalysis.key);
      gate = await sonarGet(url.toString(), credential.token, fetchImpl);
    }
  } catch (caught) {
    apiError = caught instanceof Error ? caught.message : 'SonarQube Cloud API request failed';
  }
  if (pullRequest && pullPayload) {
    try { findings = summarizeIssues({ issues: await fetchAllIssues(iid, credential.token, fetchImpl, SONAR_ORG) }); }
    catch (caught) { issuesError = caught instanceof Error ? caught.message : 'MR issue retrieval failed'; }
  }
  const report = buildReport({ iid, credential, head, pullRequest, currentAnalysis, gate, findings, issuesError, apiError });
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
    return { exitCode: 2, error: error.message, output: redact(`SonarQube Cloud diagnostics — MR !${iid}\n  credential source  ${credential.tokenSource ?? 'none'}\n  verdict            ${UNVERIFIED}\n  error              ${error.message}`, [credential.token]) };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await main(process.argv.slice(2));
  process.stdout.write(`${result.output}\n`);
  process.exitCode = result.exitCode;
}
