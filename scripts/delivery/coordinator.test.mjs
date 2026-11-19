import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateDigest, assertAgreements, assertProductionOnlyConfig, checkedCommitSha, commitTree, trustedCapability } from './coordinator.mjs';
import { assertWriteContext } from '../db/write-context.mjs';
const candidate={appSha:'a'.repeat(40),configSha:'b'.repeat(40),migrations:{'20261001000000_fixture.sql':'c'.repeat(64)}};
test('only an exact commit SHA from a delivery receipt can reach Git commands', () => {
  const sha = 'a'.repeat(40);
  assert.equal(checkedCommitSha(sha), sha);
  for (const value of [null, 12, [sha], `${sha} --upload-pack=evil`, `--upload-pack=${sha}`, `${sha}\n--exec=evil`, 'g'.repeat(40), `${sha} `]) {
    assert.throws(() => checkedCommitSha(value), /full Git commit SHA/);
  }
});
test('GitLab commit IDs are read through stdin, never subprocess arguments', () => {
  const sha='a'.repeat(40);
  const tree='b'.repeat(40);
  const execute=(program,args,options)=>{
    assert.equal(program,'git');
    assert.deepEqual(args,['cat-file','--batch-check=%(objectname) %(objecttype)']);
    assert.equal(options.input,`${sha}^{tree}\n`);
    assert.deepEqual(options.stdio,['pipe','pipe','pipe']);
    return `${tree} tree\n`;
  };
  assert.equal(commitTree(sha,execute),tree);
  assert.throws(()=>commitTree(`${sha}\n--upload-pack=evil`,execute),/full Git commit SHA/);
  assert.throws(()=>commitTree(sha,()=>`${tree} blob\n`),/Expected a Git tree/);
});
test('explicit local DEV confirmation cannot authorize PROD or a CI write', () => {
  const local = { GYMTRACK_MANUAL_DEV: 'confirmed' };
  assert.doesNotThrow(() => assertWriteContext('dev', local));
  assert.throws(() => assertWriteContext('prod', local));
  assert.throws(() => assertWriteContext('dev', {}));
  for (const patch of [{ CI: 'true' }, { CI: 'false' }, { CI_JOB_NAME: 'validate_application' }, { CI_PIPELINE_SOURCE: 'merge_request_event' }]) {
    assert.throws(() => assertWriteContext('dev', { ...local, ...patch }));
  }
});
test('candidate digest binds application, configuration and SQL bytes',()=>{
  const digest=candidateDigest(candidate);
  for(const patch of [{appSha:'d'.repeat(40)},{configSha:'e'.repeat(40)},{migrations:{'20261001000000_fixture.sql':'f'.repeat(64)}}]) assert.notEqual(candidateDigest({...candidate,...patch}),digest);
  assert.throws(()=>candidateDigest({...candidate,appSha:'main'}));
});
test('three authenticated authors must agree to exact candidate; latest revocation wins',()=>{
  const digest=candidateDigest(candidate);
  const notes=[1,2,3].map(id=>({id,author:{id},system:false,body:`release-approve ${digest}`}));
  assert.doesNotThrow(()=>assertAgreements(notes,[1,2,3],digest));
  assert.throws(()=>assertAgreements(notes.slice(0,2),[1,2,3],digest));
  assert.throws(()=>assertAgreements(notes,[1,2,4],digest));
  assert.throws(()=>assertAgreements(notes,[1,1,3],digest));
  assert.throws(()=>assertAgreements(notes,[1,2,3],'wrong'));
  assert.throws(()=>assertAgreements([...notes,{id:4,author:{id:1},body:`release-revoke ${digest}`}],[1,2,3],digest));
});
test('MR, feature branch, tag and unprotected pipelines cannot write either database',()=>{
  const valid={CI:'true',CI_COMMIT_REF_PROTECTED:'true',CI_COMMIT_BRANCH:'develop',CI_PIPELINE_SOURCE:'push',CI_JOB_NAME:'deliver_dev',GYMTRACK_DELIVERY_ENABLED:'true'};
  assert.doesNotThrow(()=>assertWriteContext('dev',valid));
  for(const patch of [{CI_PIPELINE_SOURCE:'merge_request_event'},{CI_COMMIT_BRANCH:'feature'},{CI_COMMIT_TAG:'v1'},{CI_COMMIT_REF_PROTECTED:'false'},{CI_JOB_NAME:'validate_application'}]) assert.throws(()=>assertWriteContext('dev',{...valid,...patch}));
  const prod={...valid,CI_COMMIT_BRANCH:'main',CI_JOB_NAME:'deliver_prod',GYMTRACK_PROD_ENABLED:'true',GYMTRACK_RELEASE_AUTHORIZED:'true'};
  assert.doesNotThrow(()=>assertWriteContext('prod',prod));
  assert.throws(()=>assertWriteContext('prod',{...prod,GYMTRACK_RELEASE_AUTHORIZED:'false'}));
  assert.throws(()=>assertWriteContext('prod',{...prod,GYMTRACK_PROD_ENABLED:'false'}));
});


test('PROD-only config can prepare a new candidate without deploying DEV',()=>{
  const before={'scripts/sync.mjs':'same','secrets/dev/api.env.sops':'dev','secrets/prod/api.env.sops':'old','variables.json':'old-vars'};
  const after={...before,'secrets/prod/api.env.sops':'new','variables.json':'new-vars'};
  const oldShared={'variables.json':{dev:{names:['A']},prod:{names:['B']}}};
  const newShared={'variables.json':{dev:{names:['A']},prod:{names:['B','C']}}};
  assert.doesNotThrow(()=>assertProductionOnlyConfig(before,after,oldShared,newShared));
  assert.notEqual(candidateDigest(candidate),candidateDigest({...candidate,configSha:'d'.repeat(40)}));
  for(const path of ['scripts/sync.mjs','secrets/dev/api.env.sops']) assert.throws(()=>assertProductionOnlyConfig(before,{...after,[path]:'changed'},oldShared,newShared));
  assert.throws(()=>assertProductionOnlyConfig(before,after,oldShared,{'variables.json':{dev:{names:['NEW']}}}));
});

test('only the actual git clone subcommand receives the credential capability',()=>{
  assert.equal(trustedCapability('git',['clone','--no-checkout','https://example.invalid/repo.git','dir']),'git-remote');
  // A data argument named "clone" must not elevate a local command.
  assert.equal(trustedCapability('git',['-C','clone','status']),'default');
  assert.equal(trustedCapability('git',['log','--grep','clone']),'default');
  assert.equal(trustedCapability('git',['fetch','--no-tags','origin','refs/heads/develop']),'default');
  assert.equal(trustedCapability('sops',['--decrypt','file']),'sops');
  assert.equal(trustedCapability('bash',['scripts/db/migrate.sh','apply','dev']),'sql');
  assert.equal(trustedCapability('node',['scripts/ci/assert-current-head.mjs']),'ci-context');
});
