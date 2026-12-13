import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { collectBudgetFiles, collectBudgetRuns, formatSummary, summarize } from '../qa/screen-budget-report.mjs';
import { compare, monthlyCost } from '../observability/hosting-cost-model.mjs';

const run = (project, elapsed, contextCalls = 0) => ({
  project,
  measurements: [
    { screen: '/dashboard/members', calls: ['GET /members'], contextCalls: 0, elapsedMs: elapsed },
    { screen: '/dashboard', calls: ['GET /v1/me/context', 'GET /dashboard-overview'], contextCalls: 1 + contextCalls, elapsedMs: elapsed * 3 },
  ],
});

test('screen budgets separate the cold first sample from warm repetitions', () => {
  const [summary] = summarize([run('desktop', 900), run('desktop', 300), run('desktop', 500), run('desktop', 400)]);
  const members = summary.screens.find((row) => row.screen === '/dashboard/members');
  assert.equal(members.coldMs, 900);
  assert.equal(members.warmMedianMs, 400);
  assert.equal(members.warmTarget, 'pass');
  const dashboard = summary.screens.find((row) => row.screen === '/dashboard');
  assert.equal(dashboard.warmTarget, 'miss');
  assert.equal(summary.contextCalls, 4);
  assert.equal(summary.calls, 12);
  assert.equal(summary.contextTarget, 'miss');
});

test('a single run reports insufficient warm samples instead of a pass', () => {
  const [summary] = summarize([run('mobile', 100)]);
  assert.ok(summary.screens.every((row) => row.warmTarget === 'insufficient-samples'));
  assert.match(formatSummary([summary]), /not hosted DEV or production measurements/);
});

test('recorded passes classify samples and one repeat sample is not enough for a verdict', () => {
  const sample = (pass, elapsedMs) => ({ screen: '/s', pass, navigation: 'document', calls: ['GET /s'], contextCalls: 0, elapsedMs });
  const [single] = summarize([{ project: 'p', measurements: [sample(0, 900), sample(1, 100)] }]);
  assert.equal(single.screens[0].coldMs, 900);
  assert.equal(single.screens[0].warmSamples, 1);
  assert.equal(single.screens[0].warmTarget, 'insufficient-samples');
  const [enough] = summarize([{ project: 'p', measurements: [sample(1, 300), sample(0, 900), sample(2, 500)] }]);
  assert.equal(enough.screens[0].coldMs, 900);
  assert.equal(enough.screens[0].warmMedianMs, 300);
  assert.equal(enough.screens[0].warmTarget, 'pass');
});

test('budget attachments are discovered recursively and malformed ones are rejected', () => {
  const root = mkdtempSync(join(tmpdir(), 'screen-budget-'));
  try {
    mkdirSync(join(root, 'a', 'b'), { recursive: true });
    writeFileSync(join(root, 'a', 'b', 'screen-request-budget-1.json'), '{}');
    writeFileSync(join(root, 'a', 'other.json'), '{}');
    assert.deepEqual(collectBudgetFiles(root).map((file) => file.slice(root.length)), ['/a/b/screen-request-budget-1.json']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.throws(() => summarize([{ project: 'x' }]), /Invalid screen budget attachment/);
});

test('passing runs are read from inline Playwright result attachments', () => {
  const root = mkdtempSync(join(tmpdir(), 'screen-budget-'));
  try {
    const run = { project: 'p', measurements: [{ screen: '/s', calls: ['GET /s'], contextCalls: 0, elapsedMs: 10 }] };
    const body = Buffer.from(JSON.stringify(run)).toString('base64');
    writeFileSync(join(root, 'results.json'), JSON.stringify({ suites: [{ specs: [{ tests: [{ results: [{ attachments: [{ name: 'screen-request-budget.json', body }, { name: 'other', body }] }] }] }] }] }));
    assert.deepEqual(collectBudgetRuns(root), [run]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const workload = { monthlyInvocations: 2_000_000, cpuMsPerInvocation: 30, memoryGb: 1, wallMsPerInvocation: 200, transferGbPerMonth: 10 };
const prices = { perMillionInvocations: 1, perCpuHour: 0.1, perGbHour: 0.01, perTransferGb: 0.1, monthlyBase: 5 };

test('the cost model bills memory by CPU or wall time as the provider declares', () => {
  const active = monthlyCost(workload, { name: 'active-cpu', prices, memoryBilling: 'cpu' });
  const wall = monthlyCost(workload, { name: 'wall', prices, memoryBilling: 'wall' });
  assert.equal(active.parts.invocations, 2);
  assert.ok(Math.abs(active.parts.cpu - (2_000_000 * 30 / 3_600_000) * 0.1) < 1e-9);
  assert.ok(wall.parts.memory > active.parts.memory);
  assert.equal(active.parts.base, 5);
});

test('the cost model refuses invented or missing measurements and prices', () => {
  assert.throws(() => monthlyCost({ ...workload, cpuMsPerInvocation: undefined }, { name: 'x', prices }), /measured non-negative/);
  assert.throws(() => monthlyCost(workload, { name: 'x', prices: { ...prices, perCpuHour: Number.NaN } }), /measured non-negative/);
  assert.throws(() => compare({ workload }), /measured workload and published prices/);
});
