import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';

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

function commandsOf(job) {
  return (job.steps ?? []).filter(step => step.run).map(step => step.run.command).join('\n');
}

function jobNamesOf(workflow) {
  return workflow.jobs.map(job => typeof job === 'string' ? job : Object.keys(job)[0]);
}

function parametersOf(workflow, name) {
  const invocation = workflow.jobs.find(job => job === name || Object.keys(job)[0] === name);
  return typeof invocation === 'string' ? {} : invocation?.[name];
}

test('native GitLab execution stays disabled for every event', () => {
  assert.deepEqual(gitlab.workflow.rules, [{ when: 'never' }]);
  const jobs = Object.entries(gitlab).filter(([name]) => name !== 'workflow');
  assert.equal(jobs.length, 1, 'keep only the nonexecuting external CI marker');
  for (const [, job] of jobs) assert.deepEqual(job.rules, [{ when: 'never' }]);
});

test('Vercel web and API enable Git deployments only for develop', () => {
  for (const app of ['web', 'api']) {
    const config = JSON.parse(readFileSync(new URL(`../../apps/${app}/vercel.json`, import.meta.url), 'utf8'));
    assert.deepEqual(config.git?.deploymentEnabled, { '**': false, develop: true, main: false }, app);
  }
});

test('Vercel functions run in Frankfurt next to the production Supabase project', () => {
  for (const app of ['web', 'api']) {
    const config = JSON.parse(readFileSync(new URL(`../../apps/${app}/vercel.json`, import.meta.url), 'utf8'));
    assert.deepEqual(config.regions, ['fra1'], app);
  }
});

test('CircleCI runs protected-branch-validation on main push and nightly browser validation on ops/nightly-browser push', () => {
  for (const [event, branch, tag, expected] of [
    ['push', 'feat/123-example', '', []],
    ['push', 'ci/20261017-simplify_ci_database_workflow', '', []],
    ['merge_request', 'feat/123-example', '', []],
    ['merge_request', 'develop', '', []],
    ['merge_request', 'main', '', []],
    ['push', 'develop', '', []],
    ['push', 'main', '', ['protected-branch-validation']],
    ['push', 'ops/nightly-browser', '', ['nightly-develop-browser-validation']],
    ['merge_request', 'ops/nightly-browser', '', []],
    ['tag_push', 'ops/nightly-browser', 'v1', []],
    ['push', 'ops/nightly-browser', 'v1', []],
    ['api', 'ops/nightly-browser', '', []],
    ['push', 'ops/delivery-policy', '', []],
    ['push', 'ops/delivery-state', '', []],
    ['tag_push', 'main', 'prod-v1.3.0', []],
    ['push', 'main', 'prod-v1.3.0', []],
    ['tag_push', 'develop', 'v1', []],
    ['api', 'main', '', []],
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

test('reserved policy and state branches never select an app workflow', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../scripts/delivery/policy-installation.manifest.json', import.meta.url), 'utf8'));
  for (const branch of [manifest.policyBranch, manifest.stateBranch]) {
    assert.ok(branch, 'manifest must name the reserved policy/state branch');
    const values = {
      'pipeline.trigger_parameters.gitlab.type': 'push',
      'pipeline.git.branch': branch,
      'pipeline.git.tag': '',
    };
    const selected = Object.entries(circle.workflows)
      .filter(([, workflow]) => evaluate(workflow.when, values)).map(([name]) => name);
    assert.deepEqual(selected, [], `${branch} must not run an ordinary app workflow`);
  }
});

const validationJobs = [
  'web-validation',
  'api-unit-validation',
  'api-e2e-validation',
  'delivery-validation',
  'database-validation',
  'member-browser-validation',
];
const rolloutJobs = [
  'prod-tag-and-sql',
  'prod-stage-and-smoke',
  'prod-promote-and-record',
];
const expectedJobsByWorkflow = {
  'protected-branch-validation': [...validationJobs, 'validation-gate', 'prod-rollout'],
  'nightly-develop-browser-validation': ['member-browser-validation'],
};

test('the actual workflow matches the explicit main-only job-set contract exactly', () => {
  assert.deepEqual(
    Object.keys(circle.workflows).sort(),
    Object.keys(expectedJobsByWorkflow).sort(),
  );
  for (const [workflowName, expectedJobs] of Object.entries(expectedJobsByWorkflow)) {
    const actualJobs = jobNamesOf(circle.workflows[workflowName]).sort();
    assert.deepEqual(actualJobs, [...expectedJobs].sort(), workflowName);
    assert.equal(new Set(actualJobs).size, actualJobs.length, workflowName);
  }
  const groupJobs = jobNamesOf(circle['job-groups']['prod-rollout']).sort();
  assert.deepEqual(groupJobs, [...rolloutJobs].sort());
  assert.deepEqual(
    Object.keys(circle.jobs).sort(),
    [...validationJobs, 'validation-gate', ...rolloutJobs].sort(),
  );
});

test('validation-gate requires all validation jobs and gates the serialized rollout chain', () => {
  const workflow = circle.workflows['protected-branch-validation'];
  const rolloutGroup = circle['job-groups']['prod-rollout'];
  assert.deepEqual(circle.jobs['validation-gate'], { type: 'no-op' });

  const gateParams = parametersOf(workflow, 'validation-gate');
  assert.deepEqual(Object.keys(gateParams), ['requires']);
  assert.deepEqual([...gateParams.requires].sort(), [...validationJobs].sort());

  for (const job of validationJobs) {
    const params = parametersOf(workflow, job);
    assert.equal(params.context, undefined, `${job} must not receive release context`);
    assert.equal(params.filters, undefined);
    assert.equal(params.when, undefined);
    assert.ok((circle.jobs[job].steps ?? []).every(step => !step.restore_cache && !step.save_cache),
      `${job} must never consume or write caches on main`);
  }

  assert.deepEqual(parametersOf(workflow, 'prod-rollout'), {
    'serial-group': 'gymtrack-prod-release',
    requires: ['validation-gate'],
  });
  assert.deepEqual(parametersOf(rolloutGroup, 'prod-tag-and-sql'), {
    context: 'gymtrack-prod-release',
  });
  assert.deepEqual(parametersOf(rolloutGroup, 'prod-stage-and-smoke'), {
    context: 'gymtrack-prod-release',
    requires: ['prod-tag-and-sql'],
  });
  assert.deepEqual(parametersOf(rolloutGroup, 'prod-promote-and-record'), {
    context: 'gymtrack-prod-release',
    requires: ['prod-stage-and-smoke'],
  });
});

const expectedResourceClasses = {
  'database-validation': 'small',
  'member-browser-validation': 'medium',
  'web-validation': 'small',
  'api-unit-validation': 'small',
  'api-e2e-validation': 'small',
  'delivery-validation': 'small',
  'prod-tag-and-sql': 'small',
  'prod-stage-and-smoke': 'small',
  'prod-promote-and-record': 'small',
};

test('browser acceptance is the only job on medium', () => {
  const mediumJobs = Object.entries(circle.jobs)
    .filter(([, job]) => job.resource_class === 'medium')
    .map(([name]) => name);
  assert.deepEqual(mediumJobs, ['member-browser-validation']);
});

test('every validation job preserves exact checkout, pins, frozen install and zero hosted credentials', () => {
  for (const name of validationJobs) {
    const job = circle.jobs[name];
    assert.equal(job.resource_class, expectedResourceClasses[name]);
    const commands = commandsOf(job);
    assert.match(commands, /test "\$actual" = "\$CIRCLE_SHA1"/);
    assert.match(commands, /git rev-parse HEAD/);
    assert.match(commands, /test -n "\$\{CIRCLE_SHA1:-\}"/);
    assert.match(commands, /test "\$\(node --version\)" = "v24\.18\.0"/);
    assert.match(commands, /test "\$\(pnpm --version\)" = "11\.15\.0"/);
    assert.match(commands, /pnpm install --frozen-lockfile/);
    assert.match(commands, /store-dir \/tmp\/pnpm-store/);
    assert.doesNotMatch(commands, /pnpm check(\s|$)/);
    assert.doesNotMatch(JSON.stringify(job),
      /GITLAB_RELEASE_TOKEN|GITLAB_API_TOKEN|DATABASE_URL|MIGRATION_DATABASE_URL|SOPS_AGE_KEY|VERCEL_TOKEN|SUPABASE_SERVICE_ROLE_KEY|PROD_SMOKE_OWNER_PASSWORD/);
  }

  for (const name of rolloutJobs) {
    const job = circle.jobs[name];
    assert.equal(job.resource_class, expectedResourceClasses[name]);
    const commands = commandsOf(job);
    assert.match(commands, /test "\$\{CIRCLE_BRANCH:-\}" = "main"/);
    assert.match(commands, /CIRCLE_SHA1/);
  }
});

const permittedRunFields = new Set([
  'command',
  'name',
  'shell',
  'environment',
  'background',
  'working_directory',
  'no_output_timeout',
  'when',
  'max_auto_reruns',
  'auto_rerun_delay',
  'teardown',
  'pwd',
  'path',
]);

test('every CircleCI run step declares only schema-permitted fields', () => {
  for (const [name, job] of Object.entries(circle.jobs)) {
    for (const step of job.steps ?? []) {
      const run = step.run;
      if (run === undefined || typeof run !== 'object') continue;
      for (const field of Object.keys(run)) {
        assert.ok(permittedRunFields.has(field), `${name} declares unsupported run field "${field}"`);
      }
      assert.equal(run.timeout, undefined);
    }
  }
});

test('member-browser-validation preserves deadlines, 4 shards, and e2e checks', () => {
  const job = circle.jobs['member-browser-validation'];
  assert.equal(job.parallelism, '<< parameters.shards >>');
  assert.deepEqual(parametersOf(circle.workflows['protected-branch-validation'], 'member-browser-validation'), { shards: 4 });
  assert.deepEqual(parametersOf(circle.workflows['nightly-develop-browser-validation'], 'member-browser-validation'), { shards: 2 });
  const commands = commandsOf(job);
  assert.match(commands, /timeout --signal=TERM --kill-after=30s 25m env/);
  assert.match(commands, /timeout --signal=TERM --kill-after=30s 45m/);
  assert.match(commands, /pnpm lint:e2e/);
  assert.match(commands, /pnpm typecheck:e2e/);
  assert.match(commands, /bash tests\/e2e\/member-permissions\/run\.sh/);
  assert.match(commands, /scripts\/qa\/public-receipt\.mjs/);
  const artifacts = job.steps.find(step => step.store_artifacts);
  assert.equal(artifacts.store_artifacts.path, '/tmp/member-browser-public');
  assert.equal(artifacts.store_artifacts.when, 'always');
});

test('delivery-validation runs contract, test-hygiene, knip, delivery suite, and migration history', () => {
  const commands = commandsOf(circle.jobs['delivery-validation']);
  for (const expected of [
    'pnpm check:contract',
    'pnpm lint:tests',
    'pnpm knip',
    'pnpm test:delivery',
    'node scripts/db/check-history.mjs --prefetched develop main',
  ]) {
    assert.ok(commands.includes(expected), `delivery-validation must run ${expected}`);
  }
});

test('the shared CI bridge accepts only the dispatched run for the exact GitLab revision', () => {
  const sha = 'a'.repeat(40);
  const run = {
    id: 123,
    workflow_id: 435677871,
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_sha: '1a6143dffa554b274407a5c26c0a0814d91022ef',
    display_title: 'Gymtrack · refs/heads/develop · ' + sha + ' · shared · browser ×4',
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
  };
  const bridge = readFileSync(new URL('../ci/github-shared-validation.mjs', import.meta.url), 'utf8');
  for (const [overrides, expected, error] of [
    [{}, 0, /passed/],
    [{ conclusion: 'failure' }, 1, /did not pass/],
    [{ display_title: 'another revision' }, 1, /identity did not match/],
    [{ head_sha: 'b'.repeat(40) }, 1, /identity did not match/],
  ]) {
    const fixture = `
      import assert from 'node:assert/strict';
      globalThis.fetch = async (url, request) => {
        const actions = 'https://api.github.com/repos/EGA-BUILDS/gymtrack-ci-cd/actions/';
        if (request.method === 'POST') return Response.json({workflow_run_id: 123});
        if (url === actions + 'runs/123/attempts/1/jobs?per_page=100') {
          const names = [
            'plan', 'app-validation', 'database-validation',
            ...[1, 2, 3, 4].map(shard => 'member-browser-validation (' + shard + '/4)'),
            'validation-gate', 'delivery-validation', 'publish-gitlab-status',
          ];
          const jobs = names.map(name => ({
            name, status: 'completed', conclusion: ['delivery-validation', 'publish-gitlab-status'].includes(name) ? 'skipped' : 'success',
          }));
          return Response.json({total_count: jobs.length, jobs});
        }
        return Response.json(${JSON.stringify({ ...run, ...overrides })});
      };
    `;
    const result = spawnSync(process.execPath, ['--input-type=module'], {
      input: fixture + bridge + '\nawait main();', encoding: 'utf8',
      env: { CIRCLE_SHA1: sha, CIRCLE_BRANCH: 'develop', GITHUB_ACTIONS_BRIDGE_TOKEN: 'fixture' },
    });
    assert.equal(result.status, expected, result.stderr);
    assert.match(result.stdout + result.stderr, error);
  }
});
