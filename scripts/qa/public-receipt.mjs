import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { completeJourney } from './journey-results.mjs';

export function publicReceipt(manifest, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('A full CI source SHA is required.');
  const receipt = { sourceSha: sha, result: 'incomplete', counts: {} };
  if (!manifest) return receipt;
  if (manifest.source?.sha !== sha) throw new Error('Evidence source does not match CI.');
  for (const key of ['selected', 'passed', 'failed', 'skipped', 'harness', 'behavior', 'durationMs']) {
    const value = manifest.summary?.[key];
    if (Number.isFinite(value) && value >= 0) receipt.counts[key] = value;
  }
  receipt.result = manifest.exitCode === 0 && completeJourney(manifest.summary, manifest.discovered) ? 'passed' : 'failed';
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(input, 'manifest.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const receipt = publicReceipt(manifest, process.env.CIRCLE_SHA1);
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2));
}
