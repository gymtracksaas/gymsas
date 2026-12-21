import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { completeJourney } from './journey-results.mjs';

export function publicReceipt(manifest, sha, runId) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('A full CI source SHA is required.');
  if (runId !== undefined && (typeof runId !== 'string' || !/^[0-9]+$/.test(runId))) throw new Error('A workflow run ID is required.');
  const receipt = { sourceSha: sha, ...(runId === undefined ? {} : { runId }), result: 'incomplete', counts: {} };
  if (!manifest) return receipt;
  if (manifest.source?.sha !== sha) throw new Error('Evidence source does not match CI.');
  for (const key of ['selected', 'passed', 'failed', 'skipped', 'harness', 'behavior', 'durationMs']) {
    const value = manifest.summary?.[key];
    if (Number.isFinite(value) && value >= 0) receipt.counts[key] = value;
  }
  if (Array.isArray(manifest.phases)) {
    const phases = [];
    for (const entry of manifest.phases) {
      if (!Array.isArray(entry?.command)) continue;
      const { durationMs, exitCode } = entry;
      if (!Number.isFinite(durationMs) || durationMs < 0 || !Number.isInteger(exitCode)) continue;
      const [command, executable, action, ...args] = entry.command;
      if (command === 'build:api' || command === 'build:web') {
        phases.push({ phase: command, durationMs, exitCode: Number(exitCode !== 0) });
      } else if (command === 'exec' && executable === 'playwright' && action === 'test' && !args.includes('--list')) {
        phases.push({ phase: 'runner', durationMs, exitCode: Number(exitCode !== 0) });
      }
    }
    if (phases.length > 0) receipt.phases = phases;
  }
  receipt.result = manifest.exitCode === 0 && completeJourney(manifest.summary, manifest.discovered) ? 'passed' : 'failed';
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(input, 'manifest.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const receipt = publicReceipt(manifest, process.env.CIRCLE_SHA1, process.env.GITHUB_RUN_ID);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2));
}
