import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { catalogPathFor } from './catalog-guard.mjs';
import { localPostgres17Bin, generateCandidateCatalogs } from './local-catalog-generation.mjs';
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
const allVersions=Object.keys(next).map(name=>name.slice(0,14));
const addedVersions=Object.keys(next).filter(name=>!previous[name]).map(name=>name.slice(0,14)).filter(version=>version>='20260930120000');
const missingCatalogVersions=allVersions.filter(version=>version>='20260930120000' && !existsSync(catalogPathFor(version)));
const versionsNeedingCatalog=[...new Set([...addedVersions, ...missingCatalogVersions])];
writeFileSync(file,JSON.stringify(next,null,2)+'\n');
console.log('Migration checksums registered. Review SQL and update explicit catalog/security expectations for any schema change.');
if (versionsNeedingCatalog.length>0) {
  if (localPostgres17Bin()) {
    console.log(`Generating real cumulative catalogs for unpublished/missing version(s): ${versionsNeedingCatalog.join(', ')}.`);
    generateCandidateCatalogs();
  } else {
    for (const version of versionsNeedingCatalog) {
      const destination=catalogPathFor(version);
      if (!existsSync(destination)) {
        const prior=catalogPathFor(allVersions[allVersions.indexOf(version)-1]);
        if (existsSync(prior)) writeFileSync(destination,readFileSync(prior));
        console.log(`Created catalogs/${version}.json from the previous state; review and update the post-migration catalog before merging.`);
      }
    }
    console.log(`PostgreSQL 17 is not available locally. Run 'node scripts/db/regenerate-candidate-catalogs.mjs' where PostgreSQL 17 is installed to generate real catalogs for: ${versionsNeedingCatalog.join(', ')}.`);
  }
}
