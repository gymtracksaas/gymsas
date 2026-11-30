import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';


function runHarnessWithScenario(scenario, extraArgs = []) {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      const body = 'short';
      response.writeHead(200, { 'Content-Length': String(Buffer.byteLength(body)) });
      response.end(body);
    });
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const outDir = mkdtempSync(join(tmpdir(), 'obs101-'));
      const outFile = join(outDir, 'evidence.json');
      const child = spawn(process.execPath, [
        script,
        '--target',
        `http://127.0.0.1:${port}`,
        '--scenario',
        scenario,
        '--count',
        '1',
        '--out',
        outFile,
        ...extraArgs,
      ], { cwd: root });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('close', (code) => {
        server.close();
        let evidence = null;
        try {
          evidence = JSON.parse(readFileSync(outFile, 'utf8'));
        } catch {
          evidence = null;
        }
        resolve({ code, stdout, stderr, evidence, outDir });
      });
    });
  });
}

const root = process.cwd();
const script = 'scripts/observability/otel-spike.mjs';

function runHarness(serverFactory, args = []) {
  return new Promise((resolve) => {
    const server = http.createServer(serverFactory);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const outDir = mkdtempSync(join(tmpdir(), 'obs101-'));
      const outFile = join(outDir, 'evidence.json');
      const child = spawn(process.execPath, [
        script,
        '--target',
        `http://127.0.0.1:${port}`,
        '--scenario',
        'warm-sequential',
        '--count',
        '1',
        '--out',
        outFile,
        ...args,
      ], { cwd: root });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('close', (code) => {
        server.close();
        let evidence = null;
        try {
          evidence = JSON.parse(readFileSync(outFile, 'utf8'));
        } catch {
          evidence = null;
        }
        resolve({ code, stdout, stderr, evidence, outDir });
      });
    });
  });
}

test('fully delivered 200 passes', async () => {
  const result = await runHarness((request, response) => {
    const body = 'short';
    response.writeHead(200, { 'Content-Length': String(Buffer.byteLength(body)) });
    response.end(body);
  });
  try {
    assert.equal(result.code, 0);
    assert.equal(result.evidence.countsMatch, true);
    assert.equal(result.evidence.accounted.completedRequests, 1);
    assert.equal(result.evidence.accounted.networkErrors, 0);
  } finally {
    rmSync(result.outDir, { recursive: true, force: true });
  }
});

test('truncated 200 counts as incomplete and fails', async () => {
  const result = await runHarness((request, response) => {
    response.writeHead(200, { 'Content-Length': '100' });
    response.write('short');
    setTimeout(() => request.socket.destroy(), 25);
  });
  try {
    assert.notEqual(result.code, 0);
    assert.equal(result.evidence.countsMatch, false);
    assert.equal(result.evidence.accounted.completedRequests, 0);
    assert.equal(result.evidence.accounted.networkErrors, 1);
    assert.equal(result.evidence.requests[0].status, 200);
    assert.equal(result.evidence.requests[0].bodyRead, 'failed');
  } finally {
    rmSync(result.outDir, { recursive: true, force: true });
  }
});

test('cold scenario rejects a count other than one', async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Length': '5' });
    response.end('short');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const outDir = mkdtempSync(join(tmpdir(), 'obs101-'));
  const outFile = join(outDir, 'evidence.json');
  const child = spawn(process.execPath, [
    script,
    '--target',
    `http://127.0.0.1:${port}`,
    '--scenario',
    'cold-single-request',
    '--count',
    '2',
    '--writer',
    'writer-1',
    '--out',
    outFile,
  ], { cwd: root });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve) => child.on('close', resolve));
  server.close();
  rmSync(outDir, { recursive: true, force: true });
  assert.notEqual(code, 0);
  assert.match(stderr, /count must be 1/);
});

test('cold run sends exactly one request without a writer ID', async () => {
  const result = await runHarnessWithScenario('cold-single-request', []);
  try {
    assert.equal(result.code, 0);
    assert.equal(result.evidence.countsMatch, true);
    assert.equal(result.evidence.accounted.completedRequests, 1);
    assert.equal(result.evidence.accounted.expectedRequests, 1);
    assert.equal(result.evidence.writerIdentity, null);
  } finally {
    rmSync(result.outDir, { recursive: true, force: true });
  }
});

test('offline query generation sends zero requests', async () => {
  const child = spawn(process.execPath, [
    script,
    '--print-queries',
    '--scenario',
    'cold-single-request',
    '--writer',
    'writer-123',
    '--route',
    '/health',
    '--method',
    'GET',
    '--status-class',
    '2xx',
    '--window',
    '17m',
  ], { cwd: root });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve) => child.on('close', resolve));
  assert.equal(code, 0);
  assert.equal(stderr, '');
  const parsed = JSON.parse(stdout);
  assert.ok(parsed.promql.some((query) => query.id === 'cold-writer-raw-samples'));
  assert.match(parsed.promql.find((query) => query.id === 'cold-writer-raw-samples').query, /\[17m\]$/);
  assert.ok(parsed.logql.some((query) => query.id === 'isolated-event-count'));
});

test('offline discovery sends zero requests and returns a range vector', async () => {
  const child = spawn(process.execPath, [
    script,
    '--print-queries',
    '--scenario',
    'cold-single-request',
    '--route',
    '/health',
    '--method',
    'GET',
    '--status-class',
    '2xx',
    '--window',
    '17m',
  ], { cwd: root });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const code = await new Promise((resolve) => child.on('close', resolve));
  assert.equal(code, 0);
  assert.equal(stderr, '');
  const parsed = JSON.parse(stdout);
  const discovery = parsed.promql.find((query) => query.id === 'cold-writer-discovery');
  assert.ok(discovery);
  assert.match(discovery.query, /http_server_request_duration_seconds_count\{[^}]*http_route="\/health"/);
  assert.match(discovery.query, /\[17m\]$/);
  assert.ok(parsed.logql.some((query) => query.id === 'isolated-event-count'));
});
