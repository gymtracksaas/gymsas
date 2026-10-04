import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
const directory=new URL('../../supabase/migrations/',import.meta.url);
const file=new URL('manifest.json',directory);
const previous=JSON.parse(readFileSync(file,'utf8'));
const next={};
for (const name of readdirSync(directory).filter(name=>name.endsWith('.sql')).sort((a, b) => a.localeCompare(b))) {
  if (!/^\d{14}_[a-z0-9_]+\.sql$/.test(name)) throw new Error('Invalid migration filename.');
  const hash=createHash('sha256').update(readFileSync(new URL(name,directory))).digest('hex');
  if (previous[name] && previous[name] !== hash) throw new Error(`Registered migration changed: ${name}. Add a forward migration.`);
  if (!previous[name] && name <= Object.keys(previous).sort((a, b) => a.localeCompare(b)).at(-1)) throw new Error('New migrations must follow the registered history.');
  next[name]=hash;
}
for (const name of Object.keys(previous)) if (!next[name]) throw new Error(`Registered migration removed: ${name}.`);
const catalogs=new URL('./catalogs/',import.meta.url);
const versions=Object.keys(next).map(name=>name.slice(0,14));
for (const [index,version] of versions.entries()) {
  if (version < '20260930120000') continue;
  const destination=new URL(`${version}.json`,catalogs);
  if (!existsSync(destination)) {
    const prior=new URL(`${versions[index-1]}.json`,catalogs);
    writeFileSync(destination,readFileSync(prior));
    console.log(`Created catalogs/${version}.json from the previous state; review and update the post-migration catalog before merging.`);
  }
}
writeFileSync(file,JSON.stringify(next,null,2)+'\n');
console.log('Migration checksums registered. Review SQL and update explicit catalog/security expectations for any schema change.');
