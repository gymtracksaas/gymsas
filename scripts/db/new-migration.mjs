import { spawnSync } from 'node:child_process';
const args=process.argv.slice(2);
if (args.length !== 1 || !/^[a-z][a-z0-9_]*$/.test(args[0])) throw new Error('Usage: pnpm db:new descriptive_name');
const result=spawnSync('./scripts/db/supabase.sh',['migration','new',args[0]],{stdio:'inherit'});
process.exitCode=result.status ?? 1;
