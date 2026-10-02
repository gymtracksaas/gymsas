import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const branch=process.env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME;
if (branch) {
  if (!['main','develop'].includes(branch)) throw new Error('Unsupported integration branch.');
  execFileSync('git',['fetch','--no-tags','origin',`refs/heads/${branch}`],{stdio:'pipe'});
  const base=execFileSync('git',['merge-base','HEAD','FETCH_HEAD'],{encoding:'utf8'}).trim();
  const catalogPaths=execFileSync('git',['ls-tree','-r','--name-only',base,'scripts/db/catalogs'],{encoding:'utf8'}).trim().split('\n').filter(Boolean);
  for(const path of catalogPaths) if(!execFileSync('git',['show',`${base}:${path}`]).equals(readFileSync(path))) throw new Error(`Historical catalog changed: ${path}`);
  const paths=execFileSync('git',['ls-tree','--name-only',`${base}:supabase/migrations`],{encoding:'utf8'}).trim().split('\n').filter(name=>name.endsWith('.sql'));
  for (const name of paths) {
    const old=execFileSync('git',['show',`${base}:supabase/migrations/${name}`]);
    if (!old.equals(readFileSync(`supabase/migrations/${name}`))) throw new Error(`Historical migration changed: ${name}`);
  }
}
