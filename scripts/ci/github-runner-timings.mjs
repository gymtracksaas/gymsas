import { execFileSync } from 'node:child_process';

const workflow = 'repos/EGA-BUILDS/gymtrack-ci-cd/actions/runs/';

export function runnerMinutes({ total_count: count, jobs }) {
  if (!Array.isArray(jobs) || !Number.isSafeInteger(count) || jobs.length !== count ||
      new Set(jobs.map(job => job.id)).size !== count || count === 0) {
    throw new Error('GitHub Actions returned an incomplete job inventory.');
  }
  const totals = { githubMinutes: 0, blacksmith2VcpuMinutes: 0 };
  for (const job of jobs) {
    if (job.status !== 'completed') throw new Error('Runner time requires completed jobs.');
    if (job.conclusion === 'skipped') continue;
    const elapsed = (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 60_000;
    if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Missing or invalid runner start/end times.');
    if (job.labels?.length !== 1) throw new Error('Unknown runner labels.');
    const [runner] = job.labels;
    if (runner === 'ubuntu-latest') totals.githubMinutes += elapsed;
    else if (/^blacksmith-[24]vcpu-ubuntu-/.test(runner)) {
      totals.blacksmith2VcpuMinutes += elapsed * (runner.startsWith('blacksmith-4') ? 2 : 1);
    } else throw new Error('Unknown runner labels.');
  }
  return totals;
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
    const total = grouped.get(mr) ?? { mr, runs: 0, githubMinutes: 0, blacksmith2VcpuMinutes: 0 };
    total.runs++;
    total.githubMinutes += minutes.githubMinutes;
    total.blacksmith2VcpuMinutes += minutes.blacksmith2VcpuMinutes;
    grouped.set(mr, total);
    return { mr, run, ...minutes };
  });
  return {
    monthlyBudget: { githubMinutes: 2_000, blacksmith2VcpuMinutes: 3_000 },
    runs,
    mergeRequests: [...grouped.values()],
  };
}
