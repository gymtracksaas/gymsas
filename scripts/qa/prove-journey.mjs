import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertProofSources, classifyProof, pairProofScreenshots, proofExit } from './journey-results.mjs';
import { pnpmPath } from './pnpm-path.mjs';
import { runLocalGit } from '../dev/local-git.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
function take(name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing ${name}`);
  return args.splice(index, 2)[1];
}
const baseRef = take('--base');
const headRef = take('--head', 'working-tree');
const target = take('--assertion-step');
const expectedError = take('--expected-error');
const repeats = Number(take('--repeat', '2'));
if (!Number.isInteger(repeats) || repeats < 2 || repeats > 10) throw new Error('--repeat must be between 2 and 10.');
if (!baseRef || !target || !expectedError || !args.length) throw new Error('Use --base <ref> --head <ref|working-tree> --assertion-step <exact step title> --expected-error <literal assertion text> [--repeat 2] <spec> --grep <one test>');
const parent = join(root, '.cache/journey-proof');
mkdirSync(parent, { recursive: true });
const output = mkdtempSync(join(parent, 'proof-'));
const git = (...values) => {
  const result = runLocalGit(values, { cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr?.trim() || 'Git unavailable or terminated.');
  return result.stdout.trim();
};
const pnpm = pnpmPath();
const proof = { target, expectedError, repeats, args, sides: {}, screenshots: [], exitCode: 2, worktrees: [], note: 'Proof worktrees are retained for inspection; only application code/builds vary. Current test harness and fixtures are used on both sides.' };
function formatScreenshots(pairs) {
  if (!pairs.length) return '- No proof screenshots recorded.';
  return pairs.map(pair => {
    const baseLink = pair.base ? `[base](<${pair.base}>)` : 'missing-base';
    const headLink = pair.head ? `[head](<${pair.head}>)` : 'missing-head';
    const scope = [pair.project, ...pair.test].filter(Boolean).join(' > ');
    return `- attempt ${pair.attempt} · \`${pair.label}\`${scope ? ` (${scope})` : ''}: ${pair.status} — ${baseLink} vs ${headLink}`;
  }).join('\n');
}
function persist() {
  proof.screenshots = pairProofScreenshots(proof.sides.base?.attempts ?? [], proof.sides.head?.attempts ?? [], output);
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  writeFileSync(join(output, 'proof.md'), `# Regression proof\n\nExit: ${proof.exitCode} (0 proven, 1 not proven, 2 setup failed, 3 assertion not reached)\n\nTarget step: ${target}\n\n${Object.entries(proof.sides).map(([name, side]) => `- ${name}: ${side.classification}; [attempts](${name}/)`).join('\n')}\n\n${proof.error ? `Setup error: ${proof.error}\n\n` : ''}## Screenshots\n\n${formatScreenshots(proof.screenshots)}\n\n${proof.note}\n`);
}
function checkout(name, ref) {
  if (ref === 'working-tree') return root;
  const sha = git('rev-parse', '--verify', `${ref}^{commit}`);
  const appRoot = join(output, `${name}-app`);
  git('worktree', 'add', '--detach', appRoot, sha);
  proof.worktrees.push(appRoot);
  const install = spawnSync(process.execPath, [pnpm, 'install', '--frozen-lockfile'], { cwd: appRoot, stdio: 'inherit' });
  if (install.status !== 0) throw new Error(`${name} frozen install failed`);
  return appRoot;
}

function runJourney(appRoot, sideOutput, options) {
  return spawnSync(process.execPath, [join(root, 'scripts/qa/run-journeys.mjs'), '--app-root', appRoot, '--output', sideOutput, ...options, ...args], { cwd: root, stdio: 'inherit' });
}

try {
  if (baseRef === 'working-tree') throw new Error('Base must be an immutable commit.');
  const headRoot = checkout('head', headRef);
  if (runJourney(headRoot, join(output, 'preflight'), ['--proof-preflight']).status !== 0) throw new Error('Head journey preflight failed; see preflight evidence.');
  for (const [name, appRoot] of [['base', checkout('base', baseRef)], ['head', headRoot]]) {
    const attempts = [];
    for (let attempt = 1; attempt <= repeats; attempt++) {
      const sideOutput = join(output, name, String(attempt));
      const run = runJourney(appRoot, sideOutput, [...(attempt > 1 ? ['--reuse-build'] : []), '--record']);
      const manifestPath = join(sideOutput, 'manifest.json');
      const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : undefined;
      const stepsPath = join(sideOutput, 'steps.json');
      const attachmentsPath = join(sideOutput, 'attachments.json');
      const attachments = existsSync(attachmentsPath) ? JSON.parse(readFileSync(attachmentsPath, 'utf8')) : [];
      const side = manifest?.summary ? { ...manifest, steps: existsSync(stepsPath) ? JSON.parse(readFileSync(stepsPath, 'utf8')) : [] } : undefined;
      attempts.push({ attempt, classification: run.status === manifest?.exitCode ? classifyProof(side, target, expectedError) : 'setup', source: manifest?.source, testSource: manifest?.testSource, processExitCode: run.status, output: sideOutput, attachments });
      proof.sides[name] = { attempts, classification: attempts.some(value => value.classification === 'setup') ? 'setup' : attempts.every(value => value.classification === attempts[0].classification) ? attempts[0].classification : 'scenario' };
      try {
        assertProofSources(name, attempts, proof.sides.base?.attempts[0].testSource);
      } catch (error) {
        proof.sides[name].classification = 'setup';
        throw error;
      }
      if (proof.sides[name].classification === 'setup') break;
      persist();
    }
    if (proof.sides[name].classification === 'setup') break;
  }
  proof.exitCode = proofExit(proof.sides.base?.classification ?? 'setup', proof.sides.head?.classification ?? 'setup');
} catch (error) {
  proof.error = error.message;
  console.error(error.message);
} finally {
  persist();
  console.log(`Regression proof: ${output}`);
  process.exitCode = proof.exitCode;
}
