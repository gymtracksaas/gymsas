import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertWriteContext } from '../db/write-context.mjs';
import { verifyLocalMigrations } from '../db/verify-state.mjs';
import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { assertDeliveryArguments, gitlabRequestUrl } from './inputs.mjs';
const shaPattern=/^[a-f0-9]{40}$/;
export function checkedCommitSha(value) {
  if (typeof value !== 'string') throw new Error('Expected a full Git commit SHA.');
  const match = /^[a-f0-9]{40}$/.exec(value);
  if (!match) throw new Error('Expected a full Git commit SHA.');
  return match[0];
}
export function candidateDigest(candidate) {
  if (!shaPattern.test(candidate.appSha) || !shaPattern.test(candidate.configSha)) throw new Error('Candidate requires immutable app/config SHAs.');
  return createHash('sha256').update(JSON.stringify({appSha:candidate.appSha,configSha:candidate.configSha,migrations:candidate.migrations})).digest('hex');
}
export function assertAgreements(notes,reviewers,digest) {
  if (reviewers.length !== 3 || new Set(reviewers).size !== 3 || reviewers.some(id=>!Number.isSafeInteger(id))) throw new Error('Exactly three distinct GitLab reviewer IDs must be configured.');
  const latest=new Map();
  for (const note of [...notes].sort((a,b)=>a.id-b.id)) {
    if (!note.system && reviewers.includes(note.author?.id) && [`release-approve ${digest}`,`release-revoke ${digest}`].includes(note.body?.trim())) latest.set(note.author.id,note.body.trim());
  }
  if (reviewers.some(id=>latest.get(id) !== `release-approve ${digest}`)) throw new Error('The three developers must record agreement on this exact candidate in the release MR.');
}
// Classify only the actual git subcommand: a data argument that happens to
// equal "clone" (for example `git -C clone status`) must not receive the
// credential capability. Remote git verbs other than clone keep the
// credential-free default and fail closed rather than elevate.
export const trustedCapability = (program, args) => {
  if (program === 'sops') return 'sops';
  if (program === 'bash') return 'sql';
  if (program === 'node') return 'ci-context';
  return args[0] === 'clone' ? 'git-remote' : 'default';
};
function command(program,args,options={}) {
  assertDeliveryArguments(program, args);
  try { return runTrustedProcess(program,args,{capability:trustedCapability(program,args),encoding:'utf8',stdio:['ignore','pipe','pipe'],...options}); }
  catch { throw new Error(`${program} failed; subprocess output suppressed to protect credentials.`); }
}
export function commitTree(sha, execute=command) {
  const commit=checkedCommitSha(sha);
  const result=execute('git',['cat-file','--batch-check=%(objectname) %(objecttype)'],{
    input:`${commit}^{tree}\n`,stdio:['pipe','pipe','pipe'],
  }).trim();
  if (!/^[a-f0-9]{40} tree$/.test(result)) throw new Error('Expected a Git tree for the commit.');
  return result.slice(0,40);
}
async function gitlab(path,{raw=false}={}) {
  const url=gitlabRequestUrl(path);
  const token=process.env.GITLAB_API_TOKEN;
  if (!token) throw new Error('Protected read-only GITLAB_API_TOKEN is required.');
  const response=await fetch(url,{headers:{'PRIVATE-TOKEN':token},redirect:'error',signal:AbortSignal.timeout(60000)});
  if (!response.ok) throw new Error(`GitLab read failed (${response.status}).`);
  return raw ? response.text() : response.json();
}
async function allPages(path) {
  const result=[];
  for(let page=1;page<=100;page++) {
    const rows=await gitlab(`${path}${path.includes('?')?'&':'?'}per_page=100&page=${page}`);
    if (!Array.isArray(rows)) throw new Error('Expected a complete GitLab list.');
    result.push(...rows);
    if(rows.length<100) return result;
  }
  throw new Error('GitLab pagination limit reached; refusing incomplete evidence.');
}
export function assertProductionOnlyConfig(before, after, beforeShared, afterShared) {
  const paths=new Set([...Object.keys(before),...Object.keys(after)]);
  for(const path of paths) {
    if(before[path]===after[path]) continue;
    if(/^secrets\/prod\/(web|api)\.env\.sops$/.test(path)) continue;
    if(['targets.json','variables.json','recipients.json'].includes(path) && JSON.stringify(beforeShared[path]?.dev)===JSON.stringify(afterShared[path]?.dev)) continue;
    throw new Error('Configuration changes affecting DEV or delivery implementation require a new successful DEV delivery.');
  }
}
async function verifyProductionOnlyConfig(configProject, from, to) {
  if(from===to) return;
  const tree=async ref=>Object.fromEntries((await allPages(`/projects/${configProject}/repository/tree?recursive=true&ref=${ref}`)).filter(row=>row.type==='blob').map(row=>[row.path,row.id]));
  const [before,after]=await Promise.all([tree(from),tree(to)]);
  const shared=async ref=>Object.fromEntries(await Promise.all(['targets.json','variables.json','recipients.json'].map(async path=>[path,JSON.parse(await gitlab(`/projects/${configProject}/repository/files/${encodeURIComponent(path)}/raw?ref=${ref}`,{raw:true}))])));
  assertProductionOnlyConfig(before,after,await shared(from),await shared(to));
}
export async function prepareProduction() {
  const env=process.env;
  if(env.CI!=='true' || env.CI_COMMIT_BRANCH!=='main' || env.CI_COMMIT_REF_PROTECTED!=='true' || !['push','pipeline'].includes(env.CI_PIPELINE_SOURCE) || env.GYMTRACK_PROD_ENABLED!=='true' || env.CI_JOB_NAME!=='prepare_prod') throw new Error('Protected main production preparation context required.');
  command('node',['scripts/ci/assert-current-head.mjs']);
  const project=encodeURIComponent(env.CI_PROJECT_ID);
  const configProject=encodeURIComponent('trackgym101/gymsas-config');
  command('git',['fetch','--no-tags','origin','refs/heads/develop']);
  const jobs=await allPages(`/projects/${project}/jobs?scope[]=success`);
  const mainTree=commitTree(env.CI_COMMIT_SHA);
  const dev=jobs.find(job=>{
    if(job.name!=='deliver_dev' || job.ref!=='develop' || job.status!=='success' || !shaPattern.test(job.commit?.id)) return false;
    try { return commitTree(job.commit.id)===mainTree; } catch { return false; }
  });
  if(!dev) throw new Error('No successful coordinated DEV delivery matches the current main source tree.');
  const accepted=JSON.parse(await gitlab(`/projects/${project}/jobs/${dev.id}/artifacts/delivery.json`,{raw:true}));
  const acceptedSha=checkedCommitSha(accepted.appSha);
  if(accepted.status!=='success' || accepted.environment!=='dev' || acceptedSha!==dev.commit?.id || accepted.releaseDigest!==candidateDigest(accepted)) throw new Error('Invalid DEV acceptance receipt.');
  if(commitTree(acceptedSha)!==mainTree) throw new Error('Main must have exactly the tested DEV source tree.');
  const mrs=await allPages(`/projects/${project}/repository/commits/${acceptedSha}/merge_requests`);
  const mr=mrs.find(mr=>mr.state==='merged' && mr.source_branch==='develop' && mr.target_branch==='main' && mr.sha===acceptedSha && (mr.merge_commit_sha===env.CI_COMMIT_SHA || mr.sha===env.CI_COMMIT_SHA));
  if(!mr) throw new Error('No exact develop-to-main release MR matches the accepted candidate.');
  const main=await gitlab(`/projects/${configProject}/repository/branches/main`);
  if(!main.protected || !shaPattern.test(main.commit?.id) || (env.GYMTRACK_CONFIG_SHA && env.GYMTRACK_CONFIG_SHA!==main.commit.id)) throw new Error('Config target is unprotected or trigger is stale.');
  await verifyProductionOnlyConfig(configProject,accepted.configSha,main.commit.id);
  const candidate={appSha:acceptedSha,configSha:main.commit.id,migrations:accepted.migrations,acceptedDevJobId:dev.id,releaseMrIid:mr.iid,mainSha:env.CI_COMMIT_SHA};
  candidate.releaseDigest=candidateDigest(candidate);
  writeFileSync('candidate.json',JSON.stringify(candidate,null,2)+'\n');
  console.log(`Production candidate prepared. Record three agreements in MR !${mr.iid}: release-approve ${candidate.releaseDigest}`);
}
export async function coordinate(environment) {
  if (!['dev','prod'].includes(environment)) throw new Error('Choose dev or prod.');
  const env=process.env;
  // PROD authorization is computed from authenticated GitLab notes below, never
  // trusted from a supplied pipeline variable.
  assertWriteContext(environment,{...env,GYMTRACK_RELEASE_AUTHORIZED:environment==='prod'?'true':undefined});
  if (env.CI_DEBUG_TRACE==='true' || env.CI_DEBUG_SERVICES==='true') throw new Error('Debug tracing forbidden.');
  command('node',['scripts/ci/assert-current-head.mjs']);
  verifyLocalMigrations();
  const project=encodeURIComponent(env.CI_PROJECT_ID);
  const configProject=encodeURIComponent('trackgym101/gymsas-config');
  const jobs=await allPages(`/projects/${project}/jobs?scope[]=success&scope[]=failed&scope[]=canceled`);
  let candidate;
  if(environment==='prod') {
    candidate=JSON.parse(readFileSync('candidate.json','utf8'));
    if(candidate.mainSha!==env.CI_COMMIT_SHA || candidate.releaseDigest!==candidateDigest(candidate) || !Number.isInteger(candidate.releaseMrIid)) throw new Error('Prepared production candidate does not match this pipeline.');
    const notes=await allPages(`/projects/${project}/merge_requests/${candidate.releaseMrIid}/notes?sort=asc&order_by=created_at`);
    assertAgreements(notes,JSON.parse(env.GYMTRACK_RELEASE_REVIEWERS ?? '[]'),candidate.releaseDigest);
  } else {
    const main=await gitlab(`/projects/${configProject}/repository/branches/main`);
    if(!main.protected || !shaPattern.test(main.commit?.id)) throw new Error('Config main must be protected.');
    if(env.GYMTRACK_CONFIG_SHA && env.GYMTRACK_CONFIG_SHA!==main.commit.id) throw new Error('Stale config trigger; current config main differs.');
    candidate={appSha:env.CI_COMMIT_SHA,configSha:main.commit.id,migrations:JSON.parse(readFileSync('supabase/migrations/manifest.json','utf8'))};
    candidate.releaseDigest=candidateDigest(candidate);
  }
  const localMigrations=JSON.parse(readFileSync('supabase/migrations/manifest.json','utf8'));
  if(JSON.stringify(localMigrations)!==JSON.stringify(candidate.migrations)) throw new Error('Migration set differs from DEV acceptance.');
  const previous=jobs.find(job=>job.name===`deliver_${environment}` && String(job.id)!==env.CI_JOB_ID);
  if(previous && previous.status!=='success' && String(previous.id)!==env.GYMTRACK_RECOVERY_JOB_ID) throw new Error(`Previous delivery failed. Inspect job ${previous.id}, then explicitly retry with GYMTRACK_RECOVERY_JOB_ID=${previous.id}.`);
  // Frozen before secrets are decrypted or either external system is modified.
  writeFileSync('candidate.json',JSON.stringify(candidate,null,2)+'\n');
  const directory=mkdtempSync(join(tmpdir(),'gymtrack-delivery-'));
  try {
    const config=join(directory,'config');
    const configToken=env.GITLAB_CONFIG_READ_TOKEN;
    if(!configToken || !env.SOPS_AGE_KEY || !env.VERCEL_TOKEN) throw new Error('Protected config read, SOPS and Vercel credentials are required.');
    // Askpass avoids credential-bearing remote URLs and command arguments.
    // Pass only the explicit askpass: spreading the whole parent env here
    // would trip the trusted-process loader/config denials whenever the
    // parent environment carries any such key, and defeats the narrow
    // capability boundary. The clone token still arrives via the
    // git-remote allowlist's parent fallback inside runTrustedProcess.
    const askpass=join(directory,'askpass.sh');
    writeFileSync(askpass,'#!/bin/sh\ncase "$1" in *Username*) printf "%s" oauth2 ;; *) printf "%s" "$GITLAB_CONFIG_READ_TOKEN" ;; esac\n',{mode:0o700});
    command('git',['clone','--no-checkout','https://gitlab.com/trackgym101/gymsas-config.git',config],{env:{GIT_ASKPASS:askpass}});
    command('git',['checkout','--detach',candidate.configSha],{cwd:config});
    command('git',['merge-base','--is-ancestor',candidate.configSha,'origin/main'],{cwd:config});
    command('node',['scripts/validate-config.mjs'],{cwd:config});
    const module=await import(pathToFileURL(join(config,'scripts/sync-vercel.mjs')));
    const settings=await import(pathToFileURL(join(config,'scripts/settings.mjs')));
    settings.getTarget(environment);
    const decrypt=kind=>command('sops',['--decrypt','--input-type','dotenv','--output-type','dotenv',`secrets/${environment}/${kind}.env.sops`],{cwd:config});
    const webText=decrypt('web');const apiText=decrypt('api');
    settings.validatePlain(environment,'web',webText);settings.validatePlain(environment,'api',apiText);
    command('node',['scripts/ci/assert-current-head.mjs']);
    // Narrow explicit env only (see clone above): the sql capability's
    // parent fallback supplies CI identity and MIGRATION_DATABASE_URL.
    const migrate=async()=>command('bash',['scripts/db/migrate.sh','apply',environment],{env:{GYMTRACK_TARGET_ENV:environment,GYMTRACK_RELEASE_AUTHORIZED:environment==='prod'?'true':'false'}});
    const receipt=await module.deliver({environment,appSha:candidate.appSha,appProjectId:env.CI_PROJECT_ID,configSha:candidate.configSha,webText,apiText,beforeMutation:migrate});
    writeFileSync('delivery.json',JSON.stringify({...candidate,...receipt,pipelineId:env.CI_PIPELINE_ID,jobId:env.CI_JOB_ID},null,2)+'\n');
    console.log(`Delivery complete. Release agreement text: release-approve ${candidate.releaseDigest}`);
  } finally { rmSync(directory,{recursive:true,force:true}); }
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  (process.argv[2]==='prepare-prod' ? prepareProduction() : coordinate(process.argv[2])).catch(error=>{console.error(error.message);process.exitCode=1;});
}
