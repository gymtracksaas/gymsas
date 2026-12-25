import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function compareUtf16(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

const ID_SHAPE = /^[0-9a-f]+-[0-9a-f]+$/;
const SHA_SHAPE = /^[a-f0-9]{40}$/;
const REQUIRED_PROJECTS = [
  { project: 'api', files: ['authorization.spec.ts'], minimum: 31 },
  { project: 'chromium-desktop', files: ['authentication.spec.ts'], minimum: 16 },
  { project: 'chromium-mobile', files: ['authentication.spec.ts'], minimum: 16 },
];

function fail(reason) {
  throw new Error(reason);
}

function ids(entries, label) {
  if (!Array.isArray(entries)) fail(`${label} is not an array`);
  const values = entries.map((entry) => entry?.id);
  if (values.some((value) => typeof value !== 'string' || !ID_SHAPE.test(value))) fail(`${label} has a malformed id`);
  if (new Set(values).size !== values.length) fail(`${label} has duplicate ids`);
  return values;
}

function equalSets(actual, expected, label) {
  const left = [...actual].sort(compareUtf16);
  const right = [...expected].sort(compareUtf16);
  if (left.length !== right.length || left.some((value, index) => value !== right[index])) fail(`${label} does not match`);
}

function reportTests(report) {
  const tests = [];
  const walk = (suite) => {
    for (const spec of suite?.specs ?? []) {
      for (const test of spec.tests ?? []) tests.push({ spec, test });
    }
    for (const child of suite?.suites ?? []) walk(child);
  };
  for (const suite of report?.suites ?? []) walk(suite);
  return tests;
}

function distribution(entries, fileOf) {
  const grouped = new Map();
  for (const entry of entries) {
    const project = entry.project;
    if (typeof project !== 'string' || project === '') fail('an execution is missing its project');
    const file = fileOf(entry);
    if (typeof file !== 'string' || file === '' || file.startsWith('/')) fail('an execution has no normalized file identity');
    if (!grouped.has(project)) grouped.set(project, { files: new Set(), count: 0 });
    const group = grouped.get(project);
    group.files.add(file.split('/').pop());
    group.count += 1;
  }
  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([project, group]) => ({ project, files: [...group.files].sort(compareUtf16), count: group.count }));
}

export function smokeReceipt({ expected, inventory, executed, manifest, report, sourceSha, runId }) {
  if (!SHA_SHAPE.test(sourceSha ?? '')) fail('a full CI source SHA is required');
  if (typeof runId !== 'string' || !/^[0-9]+$/.test(runId)) fail('a workflow run ID is required');

  const expectedIds = ids(expected, 'the discovered inventory');
  if (expectedIds.length === 0) fail('the discovered inventory is empty');
  equalSets(ids(inventory, 'the runtime inventory'), expectedIds, 'the runtime inventory');

  if (!Array.isArray(executed) || executed.length === 0) fail('executed test evidence is absent');
  const executedIds = ids(executed, 'the executed test evidence');
  equalSets(executedIds, expectedIds, 'the executed test evidence');
  for (const entry of executed) {
    if (entry.expectedStatus !== 'passed' || entry.status !== 'passed') fail(`execution ${entry.id} did not pass`);
    if (entry.retry !== 0) fail(`execution ${entry.id} was retried`);
  }

  if (manifest?.source?.sha !== sourceSha) fail('the manifest source does not match CI');
  if (manifest?.exitCode !== 0) fail('the runner did not exit successfully');
  if (manifest?.cleanup !== 'passed') fail('the runner cleanup did not pass');
  if (manifest?.build?.action !== 'reuse') fail('the runner did not reuse the build');

  if (report?.errors?.length !== 0) fail('the Playwright report contains global errors');
  const tests = reportTests(report);
  if (tests.length !== expectedIds.length) fail('the Playwright report execution count does not match');
  for (const { test } of tests) {
    const attempts = test?.results ?? [];
    if (test?.status !== 'expected' || test?.expectedStatus !== 'passed') fail('a reported test was not expected to pass');
    if (attempts.length !== 1 || attempts[0]?.status !== 'passed') fail('a reported test did not pass exactly once');
  }

  const reportDistribution = distribution(
    tests.map(({ spec, test }) => ({ project: test.projectName, file: spec.file })),
    (entry) => entry.file,
  );
  const executedDistribution = distribution(executed, (entry) => entry.file);
  if (JSON.stringify(executedDistribution) !== JSON.stringify(reportDistribution)) fail('execution project or file evidence does not match the report');
  if (reportDistribution.length !== REQUIRED_PROJECTS.length) fail('the report projects do not match');
  for (const [index, required] of REQUIRED_PROJECTS.entries()) {
    const actual = reportDistribution[index];
    if (actual.project !== required.project || JSON.stringify(actual.files) !== JSON.stringify(required.files) || actual.count < required.minimum) {
      fail(`the report project ${required.project} does not match`);
    }
  }

  const summary = manifest?.summary ?? {};
  const counts = {
    selected: summary.selected,
    passed: summary.passed,
    failed: summary.failed,
    skipped: summary.skipped,
    durationMs: summary.durationMs,
  };
  if (counts.selected !== expectedIds.length) fail('the selected count does not match');
  if (counts.passed !== counts.selected || counts.failed !== 0 || counts.skipped !== 0) fail('the summary counts are not a clean pass');
  if (typeof counts.durationMs !== 'number' || !Number.isFinite(counts.durationMs) || counts.durationMs < 0) fail('the summary duration is invalid');

  return {
    sourceSha,
    runId,
    result: 'passed',
    cleanup: manifest.cleanup,
    ids: [...expectedIds].sort(compareUtf16),
    counts,
    projects: reportDistribution.map(({ project, files, count }) => ({ project, files, count })),
  };
}

export function readSmokeEvidence(inventoryPath, outputDir) {
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  return {
    expected: read(inventoryPath),
    inventory: read(join(outputDir, 'inventory.json')),
    executed: read(join(outputDir, 'executed-tests.json')),
    manifest: read(join(outputDir, 'manifest.json')),
    report: read(join(outputDir, 'test-results', 'results.json')),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = {};
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 2) options[argv[index].replace(/^--/, '')] = argv[index + 1];
  for (const required of ['inventory', 'output', 'public', 'source-sha', 'run-id']) {
    if (!options[required]) {
      console.error(`Missing --${required}.`);
      process.exit(2);
    }
  }
  try {
    const evidence = readSmokeEvidence(options.inventory, options.output);
    const receipt = smokeReceipt({ ...evidence, sourceSha: options['source-sha'], runId: options['run-id'] });
    mkdirSync(options.public, { recursive: true });
    writeFileSync(join(options.public, 'expected-ids.json'), JSON.stringify([...receipt.ids], null, 2));
    writeFileSync(join(options.public, 'receipt.json'), JSON.stringify(receipt, null, 2));
    console.log(`Verified ${receipt.ids.length} Auth and API smoke tests for ${receipt.sourceSha}.`);
  } catch (error) {
    console.error(`Smoke receipt failed: ${error.message}`);
    process.exit(1);
  }
}
