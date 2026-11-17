import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

function treeDigest(root, excluded = []) {
  const hash = createHash('sha256');
  function visit(relative, path) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`Unexpected symlink in build output: ${relative}`);
    hash.update(JSON.stringify([relative, stat.isDirectory() ? 'directory' : 'file']));
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        const child = relative ? `${relative}/${name}` : name;
        if (!excluded.includes(child)) visit(child, join(path, name));
      }
    } else if (stat.isFile()) {
      hash.update(String(stat.size)).update(':').update(readFileSync(path));
    } else throw new Error(`Unexpected build output: ${relative}`);
  }
  visit('', root);
  return hash.digest('hex');
}

export function buildOutputs(root) {
  return {
    api: treeDigest(join(root, 'apps/api/dist')),
    web: treeDigest(join(root, 'apps/web/.next'), ['cache', 'trace', 'trace-build', 'diagnostics', 'server/route-cache']),
    dependencies: createHash('sha256').update(JSON.stringify(['pnpm-lock.yaml', 'node_modules/.modules.yaml', 'node_modules/.package-map.json', 'node_modules/.pnpm-workspace-state-v1.json'].map(path => [path, existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null]))).digest('hex'),
  };
}

export function assertBuildOutputs(root, stamp) {
  if (JSON.stringify(stamp) !== JSON.stringify(buildOutputs(root))) throw new Error('Build output or installed dependencies changed; rerun without --reuse-build.');
}

export function buildInputs(root, environment) {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const inputs = new Set(files.filter(path => /^(apps\/|packages\/|scripts\/qa\/)/.test(path) || (!path.includes('/') && !path.endsWith('.md'))));
  for (const directory of ['', 'apps/api', 'apps/web']) {
    const full = join(root, directory);
    if (existsSync(full)) for (const name of readdirSync(full)) {
      if (name === '.env' || name.startsWith('.env.')) inputs.add(directory ? `${directory}/${name}` : name);
    }
  }
  const hash = createHash('sha256').update(JSON.stringify({ version: 2, root: realpathSync(root), node: process.version, pnpm: '11.15.0', platform: process.platform, arch: process.arch, environment }));
  for (const path of [...inputs].sort()) {
    hash.update(JSON.stringify(path));
    const full = join(root, path);
    if (!existsSync(full)) { hash.update('missing'); continue; }
    const stat = lstatSync(full);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Unexpected build input: ${path}`);
    hash.update(String(stat.size)).update(':').update(readFileSync(full));
  }
  for (const path of ['node_modules/.modules.yaml', 'node_modules/.package-map.json', 'node_modules/.pnpm-workspace-state-v1.json']) {
    hash.update(JSON.stringify([path, existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null]));
  }
  return hash.digest('hex');
}

export async function prepareBuild(root, environment, mode, build) {
  const identity = buildInputs(root, environment);
  const stampPath = join(root, '.cache/journeys-build.json');
  let stamp;
  let reason = 'Build receipt missing.';
  if (existsSync(stampPath)) {
    try { stamp = JSON.parse(readFileSync(stampPath, 'utf8')); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; reason = 'Build receipt malformed.'; }
    if (stamp) {
      reason = 'Build inputs or toolchain changed.';
      if (stamp.identity === identity) {
        try {
          assertBuildOutputs(root, stamp.outputs);
          const buildId = readFileSync(join(root, 'apps/web/.next/BUILD_ID'), 'utf8').trim();
          if (stamp.buildId === buildId && existsSync(join(root, 'apps/api/dist/main.js'))) reason = null;
          else reason = 'Required build entrypoints changed or missing.';
        } catch (error) {
          if (error.code !== 'ENOENT' && !error.message.startsWith('Build output or installed dependencies changed;')) throw error;
          reason = 'Build outputs or dependency records changed or missing.';
        }
      }
    }
  }
  if (mode === 'reuse' && reason) throw new Error(`${reason} Strict --reuse-build refused; use automatic mode or --rebuild.`);
  if (mode !== 'rebuild' && !reason) {
    if (buildInputs(root, environment) !== identity) throw new Error('Build inputs changed during verification.');
    return { identity, action: 'reuse', reason: 'Verified build inputs, outputs and dependency records match.' };
  }
  rmSync(stampPath, { force: true });
  await build();
  const outputs = buildOutputs(root);
  const buildId = readFileSync(join(root, 'apps/web/.next/BUILD_ID'), 'utf8').trim();
  if (!existsSync(join(root, 'apps/api/dist/main.js'))) throw new Error('API build entrypoint missing.');
  if (buildInputs(root, environment) !== identity) throw new Error('Build inputs changed during execution; no reusable receipt written.');
  mkdirSync(dirname(stampPath), { recursive: true });
  const temporary = `${stampPath}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ identity, buildId, outputs }), { mode: 0o600 });
  renameSync(temporary, stampPath);
  return { identity, action: 'build', reason: mode === 'rebuild' ? 'Explicit --rebuild.' : reason };
}
