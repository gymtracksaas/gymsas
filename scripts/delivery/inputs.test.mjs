import test from 'node:test';
import assert from 'node:assert/strict';
import { gitlabRequestUrl, assertDeliveryArguments } from './inputs.mjs';
import { runTrustedProcess } from '../ci/trusted-process.mjs';

const sha = 'a'.repeat(40);
const base = 'https://gitlab.com/api/v4';
const url = path => gitlabRequestUrl(path, base, '42');
test('GitLab requests permit only the app/config projects, approved routes and query values', () => {
  for (const path of [
    '/projects/42/jobs?scope[]=success&scope[]=failed&scope[]=canceled&per_page=100&page=2',
    '/projects/42/jobs/123/artifacts/delivery.json',
    `/projects/42/repository/commits/${sha}/merge_requests?page=1&per_page=100`,
    '/projects/42/merge_requests/7/notes?sort=asc&order_by=created_at',
    '/projects/trackgym101%2Fgymsas-config/repository/branches/main',
    `/projects/trackgym101%2Fgymsas-config/repository/tree?recursive=true&ref=${sha}`,
    `/projects/trackgym101%2Fgymsas-config/repository/files/targets.json/raw?ref=${sha}`,
  ]) assert.equal(url(path).origin, 'https://gitlab.com');
  for (const path of [
    '//evil.test/projects/42/jobs', '/projects/42/../43/jobs', '/projects/43/jobs',
    '/projects/42/%2e%2e/jobs', '/projects/42/jobs#fragment',
    '/projects/42/jobs?scope[]=running', '/projects/42/jobs?page=101',
    '/projects/42/jobs?redirect=https://evil.test', '/projects/42/jobs?per_page=1000',
    '/projects/trackgym101%2Fgymsas-config/repository/files/secrets%2Fdev%2Fapi.env.sops/raw',
  ]) assert.throws(() => url(path));
  for (const origin of ['http://gitlab.com/api/v4','https://evil.test/api/v4','https://gitlab.com/api/v4/../other','https://gitlab.com/api/v4?token=secret']) assert.throws(() => gitlabRequestUrl('/projects/42/jobs', origin, '42'));
});
test('delivery command arguments cannot inject Git options, arbitrary revisions or scripts', () => {
  for (const [program, args] of [
    ['git',['cat-file','--batch-check=%(objectname) %(objecttype)']], ['git',['fetch','--no-tags','origin','refs/heads/develop']],
    ['git',['checkout','--detach',sha]], ['git',['merge-base','--is-ancestor',sha,'origin/main']],
    ['git',['clone','--no-checkout','https://gitlab.com/trackgym101/gymsas-config.git','/tmp/config']],
    ['node',['scripts/ci/assert-current-head.mjs']],
    ['sops',['--decrypt','--input-type','dotenv','--output-type','dotenv','secrets/dev/api.env.sops']],
    ['bash',['scripts/db/migrate.sh','apply','dev']],
  ]) assert.doesNotThrow(() => assertDeliveryArguments(program, args));
  for (const [program, args] of [
    ['git',['checkout','--detach','--upload-pack=evil']], ['git',['fetch','--no-tags','origin','main']],
    ['git',['rev-parse',`${sha}^{tree}`]], ['git',['rev-parse','HEAD^{tree}']], ['node',['--eval','evil()']],
    ['sops',['--decrypt','--input-type','dotenv','--output-type','dotenv','../../secret']],
    ['bash',['scripts/db/migrate.sh','apply','other']], ['sh',['-c','evil']],
  ]) assert.throws(() => assertDeliveryArguments(program, args));
});
test('trusted execution ignores an injected PATH and rejects unknown executables', () => {
  assert.match(runTrustedProcess('git', ['--version'], { encoding: 'utf8', env: { PATH: '/untrusted' } }), /^git version /);
  assert.throws(() => runTrustedProcess('arbitrary', []), /Unapproved executable/);
});
