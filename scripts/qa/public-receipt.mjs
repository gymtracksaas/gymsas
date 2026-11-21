import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { completeJourney } from './journey-results.mjs';

const PHASES = [
  { label: 'api-build', timing: 'apiBuildMs', matches: (command) => command[0] === 'build:api' },
  { label: 'web-build', timing: 'webBuildMs', matches: (command) => command[0] === 'build:web' },
  { label: 'playwright', timing: 'playwrightMs', matches: (command) => command[0] === 'exec' && command[1] === 'playwright' },
];

function knownPhase(entry) {
  const command = entry?.command;
  const durationMs = entry?.durationMs;
  if (!Array.isArray(command) || typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return undefined;
  const phase = PHASES.find((candidate) => candidate.matches(command));
  return phase && { label: phase.label, timing: phase.timing, durationMs: Math.round(durationMs) };
}

export function phaseSummary(phases) {
  const timings = {};
  let lastCompletedPhase;
  for (const entry of Array.isArray(phases) ? phases : []) {
    const phase = knownPhase(entry);
    if (!phase) continue;
    timings[phase.timing] = (timings[phase.timing] ?? 0) + phase.durationMs;
    lastCompletedPhase = phase.label;
  }
  return { timings, lastCompletedPhase };
}

export function harnessBoots(lifecycle) {
  return String(lifecycle ?? '').split('\n').reduce((count, line) => {
    if (!line.trim()) return count;
    try {
      return JSON.parse(line)?.event === 'harness-start' ? count + 1 : count;
    } catch {
      return count;
    }
  }, 0);
}

export function publicReceipt(manifest, sha, lifecycle = '') {
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('A full CI source SHA is required.');
  const receipt = { sourceSha: sha, result: 'incomplete', counts: {}, timings: {}, harnessBoots: harnessBoots(lifecycle) };
  if (!manifest) return receipt;
  if (manifest.source?.sha !== sha) throw new Error('Evidence source does not match CI.');
  for (const key of ['selected', 'passed', 'failed', 'skipped', 'harness', 'behavior', 'durationMs']) {
    const value = manifest.summary?.[key];
    if (Number.isFinite(value) && value >= 0) receipt.counts[key] = value;
  }
  const { timings, lastCompletedPhase } = phaseSummary(manifest.phases);
  receipt.timings = timings;
  if (lastCompletedPhase) receipt.lastCompletedPhase = lastCompletedPhase;
  receipt.result = manifest.exitCode === 0 && completeJourney(manifest.summary, manifest.discovered) ? 'passed' : 'failed';
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(input, 'manifest.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  let lifecycle = '';
  try { lifecycle = readFileSync(join(input, 'lifecycle.jsonl'), 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const receipt = publicReceipt(manifest, process.env.CIRCLE_SHA1, lifecycle);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2));
}
