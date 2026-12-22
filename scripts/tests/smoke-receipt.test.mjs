import assert from 'node:assert/strict';
import test from 'node:test';
import { smokeReceipt } from '../qa/smoke-receipt.mjs';

const SHA = 'a'.repeat(40);
const RUN_ID = '50843309705';
const PROJECTS = [
  { project: 'api', file: 'authorization.spec.ts', count: 31 },
  { project: 'chromium-desktop', file: 'authentication.spec.ts', count: 16 },
  { project: 'chromium-mobile', file: 'authentication.spec.ts', count: 16 },
];

function fixture() {
  const expected = [];
  const executed = [];
  const suites = [];
  for (const { project, file, count } of PROJECTS) {
    const specs = [];
    for (let index = 0; index < count; index += 1) {
      const id = `${project.length.toString(16).padStart(2, '0')}${index.toString(16).padStart(2, '0')}-${index.toString(16).padStart(4, '0')}${project.length.toString(16).padStart(2, '0')}`;
      expected.push({ id, title: [project, file, `case ${index}`], file });
      executed.push({ id, project, file, expectedStatus: 'passed', status: 'passed', retry: 0 });
      specs.push({
        id: `shared-${file}-${index}`,
        file,
        tests: [{ projectName: project, status: 'expected', expectedStatus: 'passed', results: [{ status: 'passed', retry: 0 }] }],
      });
    }
    suites.push({ title: project, specs, suites: [] });
  }
  return {
    expected,
    inventory: expected.map(({ id }) => ({ id })),
    executed,
    manifest: {
      source: { sha: SHA },
      exitCode: 0,
      cleanup: 'passed',
      build: { action: 'reuse' },
      summary: { selected: expected.length, passed: expected.length, failed: 0, skipped: 0, durationMs: 12 },
    },
    report: { suites, errors: [] },
    sourceSha: SHA,
    runId: RUN_ID,
  };
}

test('a complete passing execution produces a privacy-safe receipt', () => {
  const receipt = smokeReceipt(fixture());
  assert.equal(receipt.result, 'passed');
  assert.equal(receipt.sourceSha, SHA);
  assert.equal(receipt.runId, RUN_ID);
  assert.equal(receipt.ids.length, 63);
  assert.deepEqual(receipt.projects.map(({ project, count }) => ({ project, count })), [
    { project: 'api', count: 31 },
    { project: 'chromium-desktop', count: 16 },
    { project: 'chromium-mobile', count: 16 },
  ]);
  assert.equal(receipt.counts.selected, 63);
});

test('two projects executing the same spec keep distinct test ids', () => {
  const evidence = fixture();
  const spec = evidence.report.suites[1].specs[0];
  spec.tests.push({ projectName: 'chromium-mobile', status: 'expected', expectedStatus: 'passed', results: [{ status: 'passed', retry: 0 }] });
  evidence.executed.push({ id: 'bbbb-cccc', project: 'chromium-mobile', file: 'authentication.spec.ts', expectedStatus: 'passed', status: 'passed', retry: 0 });
  evidence.expected.push({ id: 'bbbb-cccc', title: [], file: 'authentication.spec.ts' });
  evidence.inventory.push({ id: 'bbbb-cccc' });
  evidence.manifest.summary.selected += 1;
  evidence.manifest.summary.passed += 1;
  assert.equal(spec.tests.length, 2);
  assert.equal(new Set(spec.tests.map(({ projectName }) => projectName)).size, 2);
  assert.equal(new Set(evidence.executed.map(({ id }) => id)).size, evidence.executed.length);
  assert.equal(smokeReceipt(evidence).result, 'passed');
});

test('duplicate execution ids fail', () => {
  const evidence = fixture();
  evidence.executed[1].id = evidence.executed[0].id;
  assert.throws(() => smokeReceipt(evidence), /duplicate ids/);
});

test('a missing execution fails', () => {
  const evidence = fixture();
  evidence.executed.pop();
  evidence.manifest.summary.selected -= 1;
  evidence.manifest.summary.passed -= 1;
  assert.throws(() => smokeReceipt(evidence), /executed test evidence does not match/);
});

test('an extra execution fails', () => {
  const evidence = fixture();
  evidence.executed.push({ id: 'dddd-eeee', project: 'api', file: 'authorization.spec.ts', expectedStatus: 'passed', status: 'passed', retry: 0 });
  assert.throws(() => smokeReceipt(evidence), /executed test evidence does not match/);
});

test('a failed execution fails', () => {
  const evidence = fixture();
  evidence.executed[0].status = 'failed';
  assert.throws(() => smokeReceipt(evidence), /did not pass/);
});

test('a skipped execution fails', () => {
  const evidence = fixture();
  evidence.executed[0].status = 'skipped';
  evidence.executed[0].expectedStatus = 'skipped';
  assert.throws(() => smokeReceipt(evidence), /did not pass/);
});

test('an unexpected retry fails', () => {
  const evidence = fixture();
  evidence.executed[0].retry = 1;
  assert.throws(() => smokeReceipt(evidence), /was retried/);
});

test('an incorrect source SHA fails', () => {
  const evidence = fixture();
  evidence.sourceSha = 'b'.repeat(40);
  assert.throws(() => smokeReceipt(evidence), /manifest source does not match/);
});

test('a malformed run ID fails', () => {
  const evidence = fixture();
  evidence.runId = 'not-a-run';
  assert.throws(() => smokeReceipt(evidence), /run ID/);
});

test('absent or malformed execution evidence fails', () => {
  const missing = fixture();
  missing.executed = undefined;
  assert.throws(() => smokeReceipt(missing), /evidence is absent/);
  const malformed = fixture();
  malformed.executed[0].id = 42;
  assert.throws(() => smokeReceipt(malformed), /malformed id/);
});

test('a project mismatch fails', () => {
  const evidence = fixture();
  evidence.executed[0].project = 'chromium-desktop';
  assert.throws(() => smokeReceipt(evidence), /project or file evidence does not match/);
});

test('a file mismatch fails', () => {
  const evidence = fixture();
  evidence.executed[0].file = '/absolute/authorization.spec.ts';
  assert.throws(() => smokeReceipt(evidence), /normalized file identity/);
});

test('a runtime inventory mismatch fails', () => {
  const evidence = fixture();
  evidence.inventory.pop();
  assert.throws(() => smokeReceipt(evidence), /runtime inventory does not match/);
});
