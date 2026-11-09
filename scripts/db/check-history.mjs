import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { readFileSync } from 'node:fs';
const args=process.argv.slice(2);
const prefetched=args[0] === '--prefetched';
const requestedBranches=prefetched ? args.slice(1) : args;
const branches=requestedBranches.length ? requestedBranches : [process.env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME].filter(Boolean);
for (const branch of [...new Set(branches)]) {
  if (!['main','develop'].includes(branch)) throw new Error('Unsupported integration branch.');
  if (!prefetched) runTrustedProcess('git',['fetch','--no-tags','origin',`refs/heads/${branch}`],{stdio:'pipe'});
  const ref=prefetched ? `refs/ci/history/${branch}` : 'FETCH_HEAD';
  const base=runTrustedProcess('git',['merge-base','HEAD',ref],{encoding:'utf8'}).trim();
  if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Invalid migration baseline SHA.');
  const catalogPaths=runTrustedProcess('git',['ls-tree','-r','--name-only',base,'scripts/db/catalogs'],{encoding:'utf8'}).trim().split('\n').filter(Boolean);
  for(const path of catalogPaths) {
    if (!/^scripts\/db\/catalogs\/\d{14}\.json$/.test(path)) throw new Error('Invalid historical catalog path.');
    if(!runTrustedProcess('git',['show',`${base}:${path}`]).equals(readFileSync(path))) throw new Error(`Historical catalog changed: ${path}`);
  }
  const paths=runTrustedProcess('git',['ls-tree','--name-only',`${base}:supabase/migrations`],{encoding:'utf8'}).trim().split('\n').filter(name=>name.endsWith('.sql'));
  for (const name of paths) {
    if (!/^\d{14}_[a-z0-9_]+\.sql$/.test(name)) throw new Error('Invalid historical migration filename.');
    const old=runTrustedProcess('git',['show',`${base}:supabase/migrations/${name}`]);
    if (!old.equals(readFileSync(`supabase/migrations/${name}`))) throw new Error(`Historical migration changed: ${name}`);
  }
}
