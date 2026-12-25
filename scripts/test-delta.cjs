#!/usr/bin/env node
'use strict';

const { parseArgs } = require('node:util');

const TEST_DECL_RE = /^\s*(?:it|test)(?:\.(?:each|concurrent|sequential|skip|only|todo|fixme))?\s*[(<]/;

function classifyTestFile(file) {
  const normalized = String(file).replaceAll('\\', '/');
  if (
    /^tests\/e2e\/.+\.spec\.ts$/.test(normalized) ||
    /^apps\/web\/test-support\/[^/]+\.browser\.test\.mjs$/.test(normalized)
  ) {
    return 'e2e';
  }
  if (/^apps\/api\/test\/.+\.integration\.test\.ts$/.test(normalized)) {
    return 'database';
  }
  if (/^apps\/api\/test\/.+\.e2e-spec\.ts$/.test(normalized)) {
    return 'integration';
  }
  if (
    /^apps\/api\/src\/.+\.spec\.ts$/.test(normalized) ||
    /^apps\/web\/src\/.+\.test\.mjs$/.test(normalized) ||
    normalized === 'apps/web/test-support/server-boundary.test.mjs' ||
    /^scripts\/.+\.test\.mjs$/.test(normalized)
  ) {
    return 'unit';
  }
  return null;
}

function parseTestDelta(diffText, addedFiles = []) {
  const stats = {
    unit: { addedTests: 0, removedTests: 0, addedLines: 0, removedLines: 0 },
    integration: { addedTests: 0, removedTests: 0, addedLines: 0, removedLines: 0 },
    database: { addedTests: 0, removedTests: 0, addedLines: 0, removedLines: 0 },
    e2e: { addedTests: 0, removedTests: 0, addedLines: 0, removedLines: 0 },
  };
  let currentCategory = null;
  let inHeader = false;

  for (const line of String(diffText || '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      currentCategory = null;
      inHeader = true;
      continue;
    }
    if (inHeader && (line.startsWith('+++ b/') || line.startsWith('--- a/'))) {
      const candidate = line.slice(6).replace(/\t$/, '');
      if (candidate !== '/dev/null') {
        const category = classifyTestFile(candidate);
        if (category) currentCategory = category;
      }
      continue;
    }
    if (line.startsWith('@@')) {
      inHeader = false;
      continue;
    }
    if (!currentCategory || inHeader) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      const content = line.slice(1);
      if (content.trim()) stats[currentCategory].addedLines += 1;
      if (TEST_DECL_RE.test(content)) stats[currentCategory].addedTests += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      const content = line.slice(1);
      if (content.trim()) stats[currentCategory].removedLines += 1;
      if (TEST_DECL_RE.test(content)) stats[currentCategory].removedTests += 1;
    }
  }

  const addedTestFiles = addedFiles.filter((file) => classifyTestFile(file) !== null);
  const addedBrowserFiles = addedFiles.filter((file) => classifyTestFile(file) === 'e2e');
  const netTests = Object.values(stats).reduce((sum, s) => sum + (s.addedTests - s.removedTests), 0);
  const netLines = Object.values(stats).reduce((sum, s) => sum + (s.addedLines - s.removedLines), 0);
  const triggered = netTests >= 8 || netLines >= 150 || addedTestFiles.length > 0 || addedBrowserFiles.length > 0;

  return { stats, addedTestFiles, addedBrowserFiles, netTests, netLines, triggered };
}

function formatAdvisory(result, range) {
  const lines = [`Test delta (${range}): net ${result.netTests >= 0 ? '+' : ''}${result.netTests} test(s), net ${result.netLines >= 0 ? '+' : ''}${result.netLines} line(s)`];
  for (const [category, s] of Object.entries(result.stats)) {
    const dt = s.addedTests - s.removedTests;
    const dl = s.addedLines - s.removedLines;
    if (s.addedTests || s.removedTests || s.addedLines || s.removedLines) {
      lines.push(`  - ${category}: tests ${dt >= 0 ? '+' : ''}${dt} (+${s.addedTests}/-${s.removedTests}), lines ${dl >= 0 ? '+' : ''}${dl} (+${s.addedLines}/-${s.removedLines})`);
    }
  }
  if (result.addedTestFiles.length) lines.push(`  - new test files (${result.addedTestFiles.length}): ${result.addedTestFiles.join(', ')}`);
  if (result.triggered) {
    lines.push('ADVISORY (Keep Bar): Review added tests against docs/TESTING.md — delete temporary proof tests unless types/schemas/lint/existing tests would miss a hotfix-worthy or Sacred Keep List regression.');
    if (result.addedBrowserFiles.length) {
      lines.push('ADVISORY (Browser/E2E): New browser/E2E files add module-load and shard overhead; prefer extending an existing spec file before adding a new one.');
    }
  }
  return lines.join('\n');
}

function main(argv = process.argv.slice(2), cwd = process.cwd()) {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: 'string', default: process.env.GYMTRACK_DIFF_BASE || 'origin/develop' },
      head: { type: 'string', default: 'HEAD' },
      json: { type: 'boolean', default: false },
    },
  });
  const range = `${values.base}...${values.head}`;
  const { resolveCommit, git } = require('./dev/local-git.mjs');
  const commitRange = `${resolveCommit(cwd, values.base)}...${resolveCommit(cwd, values.head)}`;
  const diffText = git(cwd, ['diff', '-U0', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', commitRange, '--']);
  const addedRaw = git(cwd, ['diff', '--name-only', '--diff-filter=A', '--no-renames', commitRange, '--']);
  const addedFiles = addedRaw.split('\n').map((s) => s.trim()).filter(Boolean);
  const result = parseTestDelta(diffText, addedFiles);
  if (values.json) {
    console.log(JSON.stringify({ range, ...result }, null, 2));
  } else {
    console.log(formatAdvisory(result, range));
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`test-delta error: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { classifyTestFile, parseTestDelta, formatAdvisory, main };
