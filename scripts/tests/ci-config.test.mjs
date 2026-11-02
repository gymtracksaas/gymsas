import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// Parse the actual configuration; do not duplicate its routing conditions in tests.
function yaml(path) {
  return JSON.parse(execFileSync('python3', ['-c',
    'import json,sys,yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))',
  ], { input: readFileSync(new URL(path, import.meta.url), 'utf8'), encoding: 'utf8' }));
}
const gitlab = yaml('../../.gitlab-ci.yml');
const circle = yaml('../../.circleci/config.yml');

function evaluate(condition, values) {
  if (typeof condition === 'boolean') return condition;
  assert.equal(Object.keys(condition).length, 1);
  const [operator, operands] = Object.entries(condition)[0];
  const resolve = value => {
    if (typeof value !== 'string' || !value.startsWith('<< ')) return value;
    const key = value.slice(3, -3);
    assert.ok(Object.hasOwn(values, key), `Missing fixture for ${key}`);
    return values[key];
  };
  switch (operator) {
    case 'equal': return resolve(operands[0]) === resolve(operands[1]);
    case 'and': return operands.every(value => evaluate(value, values));
    case 'or': return operands.some(value => evaluate(value, values));
    case 'not': return !evaluate(operands, values);
    default: throw new Error(`Unsupported workflow condition: ${operator}`);
  }
}

test('native GitLab execution stays disabled for every event', () => {
  assert.deepEqual(gitlab.workflow.rules, [{ when: 'never' }]);
  const jobs = Object.entries(gitlab).filter(([name]) => name !== 'workflow');
  assert.equal(jobs.length, 1, 'keep only the nonexecuting external CI marker');
  for (const [, job] of jobs) assert.deepEqual(job.rules, [{ when: 'never' }]);
});

test('actual CircleCI conditions select one full workflow per supported event', () => {
  for (const [event, branch, tag, expected] of [
    ['push', 'feat/123-example', '', ['pilot-validation']],
    ['push', 'ci/20261017-simplify_ci_database_workflow', '', ['pilot-validation']],
    ['merge_request', 'feat/123-example', '', []],
    ['merge_request', 'develop', '', []],
    ['merge_request', 'main', '', []],
    ['push', 'develop', '', ['protected-branch-validation']],
    ['push', 'main', '', ['protected-branch-validation']],
    ['tag_push', 'develop', 'v1', []],
    ['push', 'develop', 'v1', []],
    ['push', 'feat/123-example', 'v1', []],
    ['merge_request', 'feat/123-example', 'v1', []],
    ['api', 'develop', '', []],
  ]) {
    const values = {
      'pipeline.trigger_parameters.gitlab.type': event,
      'pipeline.git.branch': branch,
      'pipeline.git.tag': tag,
    };
    const selected = Object.entries(circle.workflows)
      .filter(([, workflow]) => evaluate(workflow.when, values)).map(([name]) => name);
    assert.deepEqual(selected, expected, `${event}: ${branch} ${tag}`);
  }
});

// The workflow-specific job-set contract for the actual configuration. This is
// intentionally explicit: a `requires` edge is not proof that a filtered job
// ran, so evidence and tests assert the exact job set for each workflow.
const expectedJobsByWorkflow = {
  'pilot-validation': [
    'application-validation',
    'database-validation',
    'candidate-catalog',
  ],
  'protected-branch-validation': [
    'application-validation',
    'database-validation',
  ],
};

test('the actual workflows match the explicit per-workflow job-set contract exactly', () => {
  assert.deepEqual(
    Object.keys(circle.workflows).sort(),
    Object.keys(expectedJobsByWorkflow).sort(),
    'no workflow may be added without updating the job-set contract',
  );

  for (const [name, expectedJobs] of Object.entries(expectedJobsByWorkflow)) {
    const actualJobs = circle.workflows[name].jobs.map(job => Object.keys(job)[0]).sort();
    assert.deepEqual(actualJobs, [...expectedJobs].sort(), `${name} must run exactly its contract set`);
  }
});

test('every required job is mandatory and uses the workflow cache scope', () => {
  for (const [name, workflow] of Object.entries(circle.workflows)) {
    assert.deepEqual(workflow.jobs.map(job => Object.keys(job)[0]).sort(),
      [...expectedJobsByWorkflow[name]].sort());
    for (const job of workflow.jobs) {
      const parameters = Object.values(job)[0];
      assert.equal(parameters.cache_scope,
        name === 'protected-branch-validation' ? 'protected' : 'untrusted');
      assert.equal(parameters.context, undefined);
    }
  }
});

test('the candidate catalog is pilot-only', () => {
  const pilotJobs = circle.workflows['pilot-validation'].jobs.map(job => Object.keys(job)[0]);
  const protectedJobs = circle.workflows['protected-branch-validation'].jobs
    .map(job => Object.keys(job)[0]);
  assert.ok(pilotJobs.includes('candidate-catalog'), 'pilot evidence requires the candidate generator');
  assert.ok(!protectedJobs.includes('candidate-catalog'),
    'a protected branch must not generate a candidate artifact');
});

test('the candidate catalog generator is separate from the validation of committed expectations', () => {
  const candidate = circle.jobs['candidate-catalog'];
  assert.ok(candidate, 'the candidate generator job exists');
  const commands = candidate.steps.filter(step => step.run).map(step => step.run.command).join('\n');
  // It GENERATES a candidate from the ordered SQL history and checks that the
  // generated artifact describes the migration. It never validates the
  // committed expectations and never replaces the validation jobs.
  assert.match(commands, /regenerate-candidate-catalogs\.mjs/);
  assert.match(commands, /verify-candidate-catalog\.mjs/);
  assert.doesNotMatch(commands, /pnpm check/);
  assert.doesNotMatch(commands, /test-isolated\.sh/);
  // The generation must be proven deterministic: the job generates twice and
  // compares the bytes.
  assert.match(commands, /cmp .*first-candidate-catalog/);
  // It stores the generated catalog so a human can review and commit it.
  assert.ok(candidate.steps.some(step => step.store_artifacts));
  // The database validation keeps checking the COMMITTED catalog.
  const db = circle.jobs['database-validation'];
  assert.ok(db.steps.some(step => step.run?.command.includes('./scripts/db/test-isolated.sh')));
  // A protected branch never generates a candidate.
  const protectedJobs = circle.workflows['protected-branch-validation'].jobs
    .map(job => Object.keys(job)[0]);
  assert.ok(!protectedJobs.includes('candidate-catalog'),
    'a protected branch must not generate a candidate artifact');
});

test('the candidate generator runs as a non-root account that owns the checkout', () => {
  const candidate = circle.jobs['candidate-catalog'];
  const commands = candidate.steps.filter(step => step.run).map(step => step.run.command).join('\n');

  // initdb refuses to run as root, and the generation must not run as root
  // either: BOTH generation passes run under the non-root account.
  const generations = candidate.steps
    .filter(step => step.run?.command.includes('regenerate-candidate-catalogs.mjs'));
  assert.equal(generations.length, 2, 'the job generates the candidate twice');
  for (const step of generations) {
    assert.match(step.run.command, /runuser -u postgres -- node scripts\/db\/regenerate-candidate-catalogs\.mjs/,
      'every generation pass runs under the non-root account');
  }
  assert.match(commands, /runuser -u postgres -- node scripts\/db\/verify-candidate-catalog\.mjs/,
    'the verification runs under the same account');
  // The account owns the checkout, so git's ownership check is satisfied
  // legitimately: the path is never made world-writable and git's safety
  // checks are never disabled.
  assert.match(commands, /chown -R postgres:postgres/);
  assert.doesNotMatch(commands, /chmod 777/);
  assert.doesNotMatch(commands, /safe\.directory/);
  assert.doesNotMatch(commands, /core\.safeDirectory/);
});

test('validation preserves exact checkout, frozen install, full app and database checks', () => {
  for (const job of Object.values(circle.jobs)) {
    assert.equal(job.resource_class, 'small');
    const commands = job.steps.filter(step => step.run).map(step => step.run.command).join('\n');
    assert.match(commands, /test "\$actual" = "\$CIRCLE_SHA1"/);
    assert.match(commands, /pnpm install --frozen-lockfile/);
    assert.doesNotMatch(JSON.stringify(job), /GITLAB_API_TOKEN|DATABASE_URL|MIGRATION_DATABASE_URL|SOPS_AGE_KEY|VERCEL_TOKEN|SUPABASE_SERVICE_ROLE_KEY/);
  }
  const app = circle.jobs['application-validation'];
  const appCommands = app.steps.filter(step => step.run).map(step => step.run.command).join('\n');
  assert.match(appCommands, /pnpm check/);
  assert.match(appCommands, /check-history\.mjs develop main/);
  const db = circle.jobs['database-validation'];
  assert.equal(db.docker[0].image, 'postgres:17.11-bookworm');
  assert.ok(db.steps.some(step => step.run?.command.includes('./scripts/db/test-isolated.sh')));
  assert.ok(db.steps.findIndex(step => step.run?.command.includes('git openssh-client')) < db.steps.indexOf('checkout'));
  // The acceptance output is stored, always: a failing job must stay
  // diagnosable from the artifact store, because the job log is not
  // retrievable with the project token.
  const acceptanceLog = db.steps.find(step => step.store_artifacts);
  assert.ok(acceptanceLog, 'the database validation stores its acceptance output');
  assert.equal(acceptanceLog.store_artifacts.when, 'always');
  assert.equal(acceptanceLog.store_artifacts.path, '/tmp/isolated-acceptance.log');
  // The stored copy must not be able to hide a failure: the run step must
  // keep the exit status of the acceptance itself.
  assert.match(
    db.steps.find(step => step.run?.command.includes('test-isolated.sh')).run.command,
    /set -o pipefail/,
  );
});

test('cache restores precede frozen installs and protected keys cannot fall back to untrusted keys', () => {
  for (const job of Object.values(circle.jobs)) {
    assert.deepEqual(job.parameters.cache_scope.enum, ['untrusted', 'protected']);
    assert.equal(job.parameters.cache_scope.default, 'untrusted');
    const restoreIndex = job.steps.findIndex(step => step.restore_cache);
    const installIndex = job.steps.findIndex(step => step.run?.command === 'pnpm install --frozen-lockfile');
    assert.ok(restoreIndex >= 0 && restoreIndex < installIndex);
    const keys = job.steps[restoreIndex].restore_cache.keys;
    assert.equal(keys.length, 1, 'no cross-scope fallback');
    assert.match(keys[0], /<< parameters.cache_scope >>-\{\{ \.Branch \}\}/);
    assert.match(keys[0], /checksum "pnpm-lock.yaml"/);
    assert.match(keys[0], /\{\{ arch \}\}/);
    for (const step of job.steps.filter(step => step.save_cache)) {
      assert.ok(job.steps.indexOf(step) > installIndex);
      assert.equal(step.save_cache.key, keys[0]);
      assert.deepEqual(step.save_cache.paths, ['/tmp/pnpm-store']);
    }
  }
  assert.equal(Object.values(circle.jobs).flatMap(job => job.steps).filter(step => step.save_cache).length, 1);
});
