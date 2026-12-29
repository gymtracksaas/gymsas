import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, sep } from 'node:path';
import { runLocalGit } from '../dev/local-git.mjs';

function compareUtf16(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

const ts = await import('../dev/ts-api.mjs').then((module) => module.default).catch(() => null);

function treeDigest(root, excluded = []) {
  const hash = createHash('sha256');
  function visit(relative, path) {
    let fd;
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if (error.code === 'ELOOP') throw new Error(`Unexpected symlink in build output: ${relative}`); throw error; }
    let stat;
    let bytes;
    let isDirectory = false;
    try {
      stat = fstatSync(fd);
      if (stat.isDirectory()) isDirectory = true;
      else if (stat.isFile()) bytes = readFileSync(fd);
      else throw new Error(`Unexpected build output: ${relative}`);
    } finally { closeSync(fd); }
    hash.update(JSON.stringify([relative, isDirectory ? 'directory' : 'file']));
    if (isDirectory) {
      for (const name of readdirSync(path).sort(compareUtf16)) {
        const child = relative ? `${relative}/${name}` : name;
        if (!excluded.includes(child)) visit(child, join(path, name));
      }
    } else {
      hash.update(String(stat.size)).update(':').update(bytes);
    }
  }
  visit('', root);
  return hash.digest('hex');
}

const targets = {
  api: { output: 'apps/api/dist', entry: 'main.js', excluded: [] },
  web: { output: 'apps/web/.next', entry: 'BUILD_ID', excluded: ['cache', 'dev', 'trace', 'trace-build', 'diagnostics', 'server/route-cache'] },
};
const installationInputs = ['node_modules/.modules.yaml', 'node_modules/.package-map.json', 'node_modules/.pnpm-workspace-state-v1.json'];
const receiptVersion = 4;

export function buildOutputs(root, target) {
  const { output, excluded } = targets[target];
  const folder = join(realpathSync(root), output);
  if (realpathSync(folder) !== folder) throw new Error(`Unexpected symlink in build output: ${output}`);
  return treeDigest(folder, excluded);
}

function assertBuildOutputs(root, target, stamp) {
  if (stamp !== buildOutputs(root, target)) throw new Error('Build outputs changed.');
}

function resolveApiTestImports(root, files, apiTestInput) {
  if (!ts) return new Set(files.filter(apiTestInput));
  const allFiles = new Set(files);
  const queue = files.filter(path => path.startsWith('apps/api/src/') && /\.(?:ts|mts|cts)$/.test(path) && !apiTestInput(path));
  const visited = new Set(queue);
  const imported = new Set();
  for (let i = 0; i < queue.length; i += 1) {
    const file = queue[i];
    const full = join(root, file);
    let fd;
    try { fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ELOOP' || error.code === 'ENOTDIR') continue; throw error; }
    let text;
    try {
      if (!fstatSync(fd).isFile() || realpathSync(full) !== full) continue;
      text = readFileSync(fd, 'utf8');
    } finally { closeSync(fd); }
    const pre = ts.preProcessFile(text, true, true);
    for (const ref of [...pre.importedFiles, ...pre.referencedFiles]) {
      if (!ref.fileName.startsWith('.')) continue;
      const candidate = posix.normalize(posix.join(posix.dirname(file), ref.fileName));
      const stem = candidate.replace(/\.(?:[cm]?js)$/, '');
      const targets = [
        candidate,
        ...(stem !== candidate ? [`${stem}.ts`, `${stem}.mts`, `${stem}.cts`, `${stem}.tsx`, `${stem}.d.ts`] : []),
        `${candidate}.ts`,
        `${candidate}.mts`,
        `${candidate}.cts`,
        `${candidate}.tsx`,
        `${candidate}.d.ts`,
        `${candidate}/index.ts`,
        `${candidate}/index.mts`,
        `${candidate}/index.cts`,
        `${candidate}/index.tsx`,
        `${candidate}/index.d.ts`,
      ];
      for (const target of targets) {
        if (!allFiles.has(target)) continue;
        if (!visited.has(target)) {
          visited.add(target);
          queue.push(target);
        }
        if (apiTestInput(target)) imported.add(target);
      }
    }
  }
  return imported;
}

export function buildInputs(root, environment, target) {
  root = realpathSync(root);
  const git = runLocalGit(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' });
  if (git.error) throw git.error;
  if (git.status !== 0) throw new Error(git.stderr?.trim() || 'Git unavailable or terminated.');
  const files = git.stdout.split('\0').filter(Boolean);
  const apiTestInput = path => /^apps\/api\/(?:test\/|src\/(?:.*spec\.ts$|payments\/financial-test-support\.ts$))/.test(path);
  const webEnv = path => /^apps\/web\/\.env(?:\.[^/]+)?$/.test(path);
  const appFiles = files.filter(path => path.startsWith(`apps/${target}/`) && !path.split('/').some(name => name.startsWith('.env')));
  const importedApiTests = target === 'api' ? resolveApiTestImports(root, appFiles, apiTestInput) : new Set();
  const inputs = new Set([
    ...appFiles.filter(path => !path.endsWith('.md') && (target !== 'web' || !path.endsWith('.test.mjs')) && (!apiTestInput(path) || importedApiTests.has(path))),
    ...files.filter(path => path.startsWith('packages/') || path.startsWith('scripts/qa/') || (!path.includes('/') && !path.endsWith('.md') && !path.startsWith('.env'))),
    ...installationInputs,
  ]);
  for (const path of appFiles) {
    if (inputs.has(path) || !path.startsWith(`apps/${target}/src/`)) continue;
    const full = join(root, path);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || realpathSync(full) !== full)) throw new Error(`Unexpected build input: ${path}`);
  }
  const web = join(root, 'apps/web');
  if (target === 'web' && existsSync(web)) {
    if (realpathSync(web) !== web) throw new Error('Unexpected build input: apps/web');
    for (const name of readdirSync(web)) if (webEnv(`apps/web/${name}`)) inputs.add(`apps/web/${name}`);
  }
  const hash = createHash('sha256').update(JSON.stringify({ version: receiptVersion, target, root, node: process.version, pnpm: '11.15.0', platform: process.platform, arch: process.arch, environment }));
  for (const path of [...inputs].sort(compareUtf16)) {
    hash.update(JSON.stringify(path));
    const full = join(root, path);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (!stat) { hash.update('missing'); continue; }
    let resolved;
    try {
      resolved = realpathSync(full);
    } catch (error) {
      throw new Error(`Unexpected build input: ${path}`, { cause: error });
    }
    if (stat.isSymbolicLink() && target === 'web' && webEnv(path)) {
      const destination = relative(root, resolved);
      if (isAbsolute(destination) || destination === '..' || destination.startsWith(`..${sep}`) || !lstatSync(resolved).isFile()) throw new Error(`Unexpected build input: ${path}`);
      hash.update(JSON.stringify(destination));
    } else if (!stat.isFile() || resolved !== full) throw new Error(`Unexpected build input: ${path}`);
    const bytes = readFileSync(resolved);
    hash.update(String(bytes.length)).update(':').update(bytes);
  }
  return hash.digest('hex');
}

function buildReason(root, target, identity, stampPath) {
  if (!existsSync(stampPath)) return 'Build receipt missing.';
  let stamp;
  try {
    stamp = JSON.parse(readFileSync(stampPath, 'utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return 'Build receipt malformed.';
  }
  if (stamp?.version !== receiptVersion || stamp.identity !== identity) return 'Build inputs or toolchain changed.';
  try {
    assertBuildOutputs(root, target, stamp.outputs);
    const { output, entry } = targets[target];
    if (lstatSync(join(root, output, entry), { throwIfNoEntry: false })?.isFile()) return null;
    return 'Required build entrypoint missing.';
  } catch (error) {
    if (error.code !== 'ENOENT' && error.message !== 'Build outputs changed.') throw error;
    return 'Build outputs changed or missing.';
  }
}

export async function prepareBuild(root, environment, mode, build, { parallel = false, planned = () => {} } = {}) {
  const plan = Object.entries(targets).map(([target, { output, entry }]) => {
    const identity = buildInputs(root, environment, target);
    const stampPath = join(root, `.cache/journeys-build-${target}.json`);
    const reason = mode === 'rebuild' ? 'Explicit --rebuild.' : buildReason(root, target, identity, stampPath);
    return { target, identity, stampPath, output, entry, reason };
  });
  const pending = plan.filter(item => item.reason);
  if (mode === 'reuse' && pending.length) throw new Error(`${pending.map(({ target, reason }) => `${target}: ${reason}`).join(' ')} Strict --reuse-build refused; use automatic mode or --rebuild.`);
  const result = Object.fromEntries(plan.map(({ target, identity, reason }) => [target, {
    identity, action: reason ? 'build' : 'reuse', reason: reason ?? 'Verified build inputs and outputs match.',
  }]));
  planned(result);
  for (const { target, identity, reason } of plan) {
    if (!reason && buildInputs(root, environment, target) !== identity) throw new Error(`${target} build inputs changed during verification.`);
  }
  async function rebuild({ target, identity, stampPath, output, entry }) {
    rmSync(stampPath, { force: true });
    await build(target);
    const outputs = buildOutputs(root, target);
    if (!lstatSync(join(root, output, entry), { throwIfNoEntry: false })?.isFile()) throw new Error(`${target} build entrypoint missing.`);
    if (buildInputs(root, environment, target) !== identity) throw new Error(`${target} build inputs changed during execution; no reusable receipt written.`);
    mkdirSync(dirname(stampPath), { recursive: true });
    const temporary = `${stampPath}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ version: receiptVersion, identity, outputs }), { mode: 0o600 });
    renameSync(temporary, stampPath);
  }
  if (parallel && pending.length > 1) {
    const results = await Promise.allSettled(pending.map(rebuild));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  } else {
    for (const item of pending) await rebuild(item);
  }
  return result;
}
