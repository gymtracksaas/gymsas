import { execFileSync } from 'node:child_process';

const workflow = 'repos/EGA-BUILDS/gymtrack-ci-cd/actions/runs/';
const avreaApi = 'https://api.avrea.com';

const githubRates = {
  'ubuntu-latest': 0.006,
  'ubuntu-24.04-arm': 0.005,
  'ubuntu-slim': 0.002,
};

const avreaRatePer2VcpuMin = 0.004;
const planningCapPercent = 80;

function roundMetric(value) {
  return Math.round(value * 10_000) / 10_000;
}

function roundPercent(value) {
  return Math.round(value * 100) / 100;
}

function redact(text, secrets) {
  let result = String(text);
  for (const secret of secrets) {
    if (secret) result = result.split(secret).join('[redacted]');
  }
  return result;
}

function requiredText(source, ...names) {
  for (const name of names) {
    const value = source?.[name];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  throw new Error('Avrea billing usage is missing ' + names[0] + '.');
}

function requiredAmount(source, ...names) {
  for (const name of names) {
    const value = source?.[name];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  }
  throw new Error('Avrea billing usage is missing ' + names[0] + '.');
}

export function runnerMinutes({ total_count: count, jobs }) {
  if (!Array.isArray(jobs) || !Number.isSafeInteger(count) || jobs.length !== count ||
      new Set(jobs.map(job => job.id)).size !== count || count === 0) {
    throw new Error('GitHub Actions returned an incomplete job inventory.');
  }
  const totals = {
    githubMinutes: 0,
    githubEstimatedUsd: 0,
    blacksmith2VcpuMinutes: 0,
    avrea2VcpuMinutes: 0,
    avreaEstimatedUsd: 0,
  };
  for (const job of jobs) {
    if (job.status !== 'completed') throw new Error('Runner time requires completed jobs.');
    if (job.conclusion === 'skipped') continue;
    const elapsed = (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 60_000;
    if (job.conclusion === 'cancelled' &&
        (!job.started_at || !job.completed_at || !Number.isFinite(elapsed) || elapsed < 0 ||
         !job.labels?.length)) {
      continue;
    }
    if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Missing or invalid runner start/end times.');
    if (job.labels?.length !== 1) throw new Error('Unknown runner labels.');
    const [runner] = job.labels;
    if (Object.hasOwn(githubRates, runner)) {
      totals.githubMinutes += elapsed;
      totals.githubEstimatedUsd += Math.max(1, Math.ceil(elapsed)) * githubRates[runner];
      continue;
    }
    const blacksmith = /^blacksmith-([24])vcpu-ubuntu-/.exec(runner);
    if (blacksmith) {
      const vcpuFactor = blacksmith[1] === '4' ? 2 : 1;
      const archFactor = runner.endsWith('-arm') ? 0.625 : 1;
      totals.blacksmith2VcpuMinutes += elapsed * vcpuFactor * archFactor;
      continue;
    }
    const avrea = /^avrea-ubuntu-(?:24\.04|latest)(?:-(1|2|4)-vcpu|-(4-vcpu-8gb))?$/.exec(runner);
    if (avrea) {
      const vcpuFactor = avrea[2] ? 1.5 : avrea[1] === '1' ? 0.5 : avrea[1] === '4' ? 2 : 1;
      const equivalentMinutes = elapsed * vcpuFactor;
      totals.avrea2VcpuMinutes += equivalentMinutes;
      totals.avreaEstimatedUsd += equivalentMinutes * avreaRatePer2VcpuMin;
      continue;
    }
    throw new Error('Unknown runner labels.');
  }
  return {
    githubMinutes: roundMetric(totals.githubMinutes),
    githubEstimatedUsd: roundMetric(totals.githubEstimatedUsd),
    blacksmith2VcpuMinutes: roundMetric(totals.blacksmith2VcpuMinutes),
    avrea2VcpuMinutes: roundMetric(totals.avrea2VcpuMinutes),
    avreaEstimatedUsd: roundMetric(totals.avreaEstimatedUsd),
  };
}

export async function fetchAvreaBillingUsage({ token, fetchImpl = globalThis.fetch } = {}) {
  if (typeof token !== 'string' || token.trim() === '') {
    throw new Error('An Avrea service token is required to read billing usage.');
  }
  const secrets = [token];
  const read = async (path) => {
    let response;
    try {
      response = await fetchImpl(avreaApi + path, {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(redact('Avrea billing request failed: ' + detail.split('\n')[0], secrets));
    }
    if (!response?.ok) {
      throw new Error('Avrea billing API returned HTTP ' + String(response?.status ?? 'unknown') + '.');
    }
    try {
      return await response.json();
    } catch {
      throw new Error('Avrea billing API returned an invalid JSON response.');
    }
  };

  const identity = await read('/service-tokens/self');
  const organization = identity?.organization_id ?? identity?.organizationId;
  const organizationId = typeof organization === 'number' && Number.isSafeInteger(organization) && organization > 0
    ? String(organization)
    : typeof organization === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(organization) ? organization : null;
  if (!organizationId) {
    throw new Error('Avrea service token lookup did not return a usable organization.');
  }

  const rawUsage = await read('/orgs/' + organizationId + '/billing/current-usage');
  const usage = rawUsage && typeof rawUsage === 'object' && !Array.isArray(rawUsage) &&
    rawUsage.data && typeof rawUsage.data === 'object' && !Array.isArray(rawUsage.data)
    ? rawUsage.data
    : rawUsage;
  const periodStart = requiredText(usage, 'period_start', 'periodStart');
  const periodEnd = requiredText(usage, 'period_end', 'periodEnd');
  const freeMinutesTotal = requiredAmount(usage, 'free_tier_minutes_total', 'free_minutes_total', 'freeMinutesTotal');
  const freeMinutesRemaining = requiredAmount(usage, 'free_tier_minutes_remaining', 'free_minutes_remaining', 'freeMinutesRemaining');
  const freeCentsTotal = requiredAmount(usage, 'free_tier_cents_total', 'free_cents_total', 'freeCentsTotal');
  const freeCentsRemaining = requiredAmount(usage, 'free_tier_cents_remaining', 'free_cents_remaining', 'freeCentsRemaining');
  if (freeMinutesRemaining > freeMinutesTotal || freeCentsRemaining > freeCentsTotal) {
    throw new Error('Avrea billing usage reported an inconsistent free allowance.');
  }
  if (freeMinutesTotal === 0) {
    throw new Error('Avrea billing usage reported no free-minute allowance.');
  }
  const usedPercent = roundPercent(((freeMinutesTotal - freeMinutesRemaining) / freeMinutesTotal) * 100);
  return {
    periodStart,
    periodEnd,
    freeMinutesTotal,
    freeMinutesRemaining,
    freeCentsTotal,
    freeCentsRemaining,
    usedPercent,
    overPlanningCap80: usedPercent >= planningCapPercent,
  };
}

function github(path) {
  return JSON.parse(execFileSync('gh', ['api', path], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }));
}

export function collectGitHubRunnerTimings(entries, fetchRecord = github) {
  const ids = new Set();
  const grouped = new Map();
  const runs = entries.map(entry => {
    const match = /^([1-9]\d*):([1-9]\d*)$/.exec(entry);
    if (!match) throw new Error('Use --github-run <GitLab MR IID>:<GitHub run ID>.');
    const [, mr, run] = match;
    if (ids.has(run)) throw new Error('A GitHub run can only appear once.');
    ids.add(run);
    const path = workflow + run;
    const record = fetchRecord(path);
    if (String(record.id) !== run || record.workflow_id !== 435677871 || record.run_attempt !== 1 ||
        record.head_branch !== 'main' || record.status !== 'completed') {
      throw new Error('GitHub did not return a completed Gymtrack validation run on attempt 1.');
    }
    const minutes = runnerMinutes(fetchRecord(path + '/attempts/1/jobs?per_page=100'));
    const total = grouped.get(mr) ?? {
      mr, runs: 0, githubMinutes: 0, githubEstimatedUsd: 0,
      blacksmith2VcpuMinutes: 0, avrea2VcpuMinutes: 0, avreaEstimatedUsd: 0,
    };
    total.runs++;
    total.githubMinutes = roundMetric(total.githubMinutes + minutes.githubMinutes);
    total.githubEstimatedUsd = roundMetric(total.githubEstimatedUsd + minutes.githubEstimatedUsd);
    total.blacksmith2VcpuMinutes = roundMetric(total.blacksmith2VcpuMinutes + minutes.blacksmith2VcpuMinutes);
    total.avrea2VcpuMinutes = roundMetric(total.avrea2VcpuMinutes + minutes.avrea2VcpuMinutes);
    total.avreaEstimatedUsd = roundMetric(total.avreaEstimatedUsd + minutes.avreaEstimatedUsd);
    grouped.set(mr, total);
    return { mr, run, ...minutes };
  });
  return {
    monthlyBudget: { githubUsd: 12, blacksmith2VcpuMinutes: 3_000, avrea2VcpuMinutes: 3_000, avreaUsd: 12 },
    runs,
    mergeRequests: [...grouped.values()],
  };
}
