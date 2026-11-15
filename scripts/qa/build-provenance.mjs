import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export function treeDigest(root, excluded = [], followLinks = false, visited = new Set()) {
  const hash = createHash('sha256');
  function visit(relative, path) {
    let stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      if (!followLinks) throw new Error(`Unexpected symlink in build output: ${relative}`);
      const target = realpathSync(path);
      hash.update(JSON.stringify([relative, 'link', target]));
      path = target;
      stat = lstatSync(target);
    }
    hash.update(JSON.stringify([relative, stat.isDirectory() ? 'directory' : 'file']));
    if (stat.isDirectory()) {
      const resolved = realpathSync(path);
      if (visited.has(resolved)) return;
      visited.add(resolved);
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
  const dependencies = new Set();
  return {
    api: treeDigest(join(root, 'apps/api/dist')),
    web: treeDigest(join(root, 'apps/web/.next'), ['cache', 'trace', 'trace-build', 'diagnostics']),
    dependencies: createHash('sha256').update(readFileSync(join(root, 'pnpm-lock.yaml'))).update(JSON.stringify(['', 'apps/api', 'apps/web'].map(path => treeDigest(join(root, path, 'node_modules'), ['.cache'], true, dependencies)))).digest('hex'),
  };
}

export function assertBuildOutputs(root, stamp) {
  if (JSON.stringify(stamp) !== JSON.stringify(buildOutputs(root))) throw new Error('Build output or installed dependencies changed; rerun without --reuse-build.');
}
