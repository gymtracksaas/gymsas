import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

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
