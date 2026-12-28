import { readFileSync, readdirSync, writeFileSync, existsSync, openSync, closeSync, unlinkSync } from 'node:fs';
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
const addedVersions=new Set(Object.keys(next).filter(name=>!previous[name]).map(name=>name.slice(0,14)));
const versionsNeedingCatalog=allVersions.filter(version=>version>='20260930120000' && (addedVersions.has(version) || !existsSync(catalogPathFor(version))));
writeFileSync(file,JSON.stringify(next,null,2)+'\n');
console.log('Migration checksums registered. Review SQL and update explicit catalog/security expectations for any schema change.');
if (versionsNeedingCatalog.length>0) {
  if (localPostgres17Bin()) {
    console.log(`Generating real cumulative catalogs for unpublished/missing version(s): ${versionsNeedingCatalog.join(', ')}.`);
    generateCandidateCatalogs();
  } else {
    for (const version of versionsNeedingCatalog) {
      const destination=catalogPathFor(version);
      let fd;
      try {
        fd=openSync(destination,'wx');
      } catch (error) {
        if (error.code==='EEXIST') continue;
        throw error;
      }
      let created=false;
      try {
        const priorVersion=allVersions[allVersions.indexOf(version)-1];
        const prior=priorVersion ? catalogPathFor(priorVersion) : null;
        const missingMessage=`Cannot seed catalogs/${version}.json: prior catalog ${prior ?? 'none'} is missing. Run 'node scripts/db/regenerate-candidate-catalogs.mjs' where PostgreSQL 17 is installed.`;
        if (!prior) throw new Error(missingMessage);
        let bytes;
        try {
          bytes=readFileSync(prior);
        } catch (error) {
          if (error.code==='ENOENT') throw new Error(missingMessage);
          throw error;
        }
        writeFileSync(fd,bytes);
        created=true;
      } finally {
        closeSync(fd);
        if (!created) unlinkSync(destination);
      }
      console.log(`Created catalogs/${version}.json from the previous state; review and update the post-migration catalog before merging.`);
    }
    console.log(`PostgreSQL 17 is not available locally. Run 'node scripts/db/regenerate-candidate-catalogs.mjs' where PostgreSQL 17 is installed to generate real catalogs for: ${versionsNeedingCatalog.join(', ')}.`);
  }
}
