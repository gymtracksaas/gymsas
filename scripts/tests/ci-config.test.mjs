import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';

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

function commandsOf(job) {
  return stepsOf(job, true).filter(step => step.run).map(step => step.run.command).join('\n');
}

function stepsOf(job, useFeatureCache) {
  return job.steps.flatMap(step => {
    if (!step.when) return [step];
    assert.equal(step.when.condition, '<< parameters.use_feature_cache >>');
    return useFeatureCache ? step.when.steps : [];
  });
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

test('actual CircleCI conditions select one full workflow per supported event', () => {
  for (const [event, branch, tag, expected] of [
    ['push', 'feat/123-example', '', ['pilot-validation']],
    ['push', 'ci/20261017-simplify_ci_database_workflow', '', ['pilot-validation']],
    ['merge_request', 'feat/123-example', '', []],
    ['merge_request', 'develop', '', []],
    ['merge_request', 'main', '', []],
    ['push', 'develop', '', ['develop-shared-validation']],
    ['push', 'main', '', ['protected-branch-validation']],
    ['push', 'ops/delivery-policy', '', []],
    ['push', 'ops/delivery-state', '', []],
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

// The workflow-specific job-set contract for the actual configuration. This is
// intentionally explicit: a `requires` edge is not proof that a filtered job
// ran, so evidence and tests assert the exact job set for each workflow.
const validationJobs = [
  'web-validation',
  'api-unit-validation',
  'api-e2e-validation',
  'delivery-validation',
  'database-validation',
  'member-browser-validation',
];
const expectedJobsByWorkflow = {
  'pilot-validation': [...validationJobs, 'candidate-catalog', 'validation-gate'],
  'protected-branch-validation': [...validationJobs, 'validation-gate'],
  'develop-shared-validation': [
    'github-shared-validation', 'api-e2e-validation', 'delivery-validation', 'validation-gate',
  ],
};

test('the actual workflows match the explicit per-workflow job-set contract exactly', () => {
  assert.deepEqual(
    Object.keys(circle.workflows).sort(),
    Object.keys(expectedJobsByWorkflow).sort(),
    'no workflow may be added without updating the job-set contract',
  );

  for (const [name, expectedJobs] of Object.entries(expectedJobsByWorkflow)) {
    const actualJobs = jobNamesOf(circle.workflows[name]).sort();
    assert.deepEqual(actualJobs, [...expectedJobs].sort(), `${name} must run exactly its contract set`);
    assert.equal(new Set(actualJobs).size, actualJobs.length, `${name} must not repeat a job`);
  }

  // The configuration defines exactly the jobs its workflows can run.
  assert.deepEqual(
    Object.keys(circle.jobs).sort(),
    [...new Set(Object.values(expectedJobsByWorkflow).flat())].sort(),
    'no job may exist outside the workflow contracts',
  );
});

test('the candidate catalog is pilot-only', () => {
  const pilotJobs = jobNamesOf(circle.workflows['pilot-validation']);
  const protectedJobs = jobNamesOf(circle.workflows['protected-branch-validation']);
  assert.ok(pilotJobs.includes('candidate-catalog'), 'pilot evidence requires the candidate generator');
  assert.ok(!protectedJobs.includes('candidate-catalog'),
    'a protected branch must not generate a candidate artifact');
});

test('validation-gate requires the complete job set of each workflow', () => {
  const gate = circle.jobs['validation-gate'];
  assert.deepEqual(gate, { type: 'no-op' },
    'the gate must consume no compute: no steps, resource class or cache parameters');

  for (const [name, expectedJobs] of Object.entries(expectedJobsByWorkflow)) {
    const requiredJobs = expectedJobs.filter(job => job !== 'validation-gate');
    const parameters = parametersOf(circle.workflows[name], 'validation-gate');
    assert.ok(parameters, `${name} must invoke the gate`);
    assert.deepEqual(Object.keys(parameters), ['requires'], 'the gate takes only a requires list');
    assert.equal(parameters.requires.length, requiredJobs.length,
      `${name} gate must have exactly ${requiredJobs.length} requirements`);
    assert.deepEqual([...parameters.requires].sort(), requiredJobs.sort(),
      `${name} gate must require every other job exactly once`);
    assert.equal(parameters.filters, undefined);
    assert.equal(parameters.when, undefined);
    assert.equal(parameters.use_feature_cache, undefined, 'the gate is not a cache-aware build job');
    assert.equal(parameters.context, undefined);

    for (const job of jobNamesOf(circle.workflows[name])) {
      const jobParameters = parametersOf(circle.workflows[name], job);
      assert.equal(jobParameters.filters, undefined, `${job} must stay mandatory`);
      assert.equal(jobParameters.when, undefined, `${job} must stay mandatory`);
      if (job === 'github-shared-validation') {
        assert.equal(name, 'develop-shared-validation');
        assert.deepEqual(jobParameters, { context: 'gymtrack-actions-pilot' });
        const [checkout, bridge] = circle.jobs[job].steps;
        assert.equal(checkout, 'checkout');
        assert.match(bridge.run.command, /test "\$actual" = "\$CIRCLE_SHA1"/);
        assert.match(bridge.run.command, /node scripts\/ci\/github-shared-validation\.mjs/);
        assert.equal(circle.jobs[job].steps.length, 2);
        continue;
      }
      assert.equal(jobParameters.context, undefined);
      if (job === 'validation-gate') continue;
      const expected = name === 'pilot-validation' ? { use_feature_cache: true } : {};
      if (name === 'pilot-validation' && job === 'member-browser-validation') expected.shards = 4;
      assert.deepEqual(jobParameters, expected);
      if (name !== 'pilot-validation') {
        const steps = stepsOf(circle.jobs[job], false);
        assert.ok(steps.every(step => !step.restore_cache && !step.save_cache),
          `${job} must never consume or write protected caches`);
      }
    }
  }
});

test('the candidate catalog generator is separate from the validation of committed expectations', () => {
  const candidate = circle.jobs['candidate-catalog'];
  assert.ok(candidate, 'the candidate generator job exists');
  const commands = commandsOf(candidate);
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
  for (const name of ['database-validation', 'candidate-catalog']) {
    const job = circle.jobs[name];
    const commands = commandsOf(job);
    assert.equal([...commands.matchAll(/apt-get update/g)].length, 1, name);
    assert.equal([...commands.matchAll(/apt-get install/g)].length, 1, name);
    assert.match(job.steps[0].run.command, /git openssh-client ca-certificates curl xz-utils/);
  }

  const db = circle.jobs['database-validation'];
  assert.ok(db.steps.some(step => step.run?.command.includes('./scripts/db/test-isolated.sh')));
});

test('candidate generation fetches both protected refs into remote-tracking refs', () => {
  const step = circle.jobs['candidate-catalog'].steps
    .find(step => step.run?.name === 'Fetch the protected branch refs the frozen-catalog guard reads');
  assert.ok(step);
  assert.match(step.run.command,
    /git fetch --no-tags origin \+refs\/heads\/develop:refs\/remotes\/origin\/develop \+refs\/heads\/main:refs\/remotes\/origin\/main/);
});

test('the determinism check verifies every catalog without hardcoded version fallbacks', () => {
  const step = circle.jobs['candidate-catalog'].steps
    .find(step => step.run?.name === 'Confirm the generation is deterministic');
  assert.ok(step, 'the determinism step exists');
  const command = step.run.command;
  assert.match(command, /cp -R scripts\/db\/catalogs \/tmp\/first-candidate-catalog/);
  assert.match(command, /--verify-determinism/);
  assert.match(command, /for file in scripts\/db\/catalogs\/\*\.json/);
  assert.match(command, /cmp .*first-candidate-catalog/);
  assert.doesNotMatch(command, /20261029080543|20261024000000|20261020020000/);
  assert.equal((command.match(/if \[ ! -f "\$candidate" \]; then/g) ?? []).length, 0,
    'the hardcoded fallback chain is gone');
});

test('the candidate generator runs as a non-root account that owns the checkout', () => {
  const candidate = circle.jobs['candidate-catalog'];
  const commands = commandsOf(candidate);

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

// The measured resource-class contract. Batch 3 benchmarked the critical
// `database-validation` job on `medium`: 220.6 s against 216.2-226.3 s on
// `small`, inside run-to-run variance and at twice the credit rate. Only
// browser acceptance uses `medium` for web build memory headroom.
const expectedResourceClasses = {
  'database-validation': 'small',
  'member-browser-validation': 'medium',
  'candidate-catalog': 'small',
  'web-validation': 'small',
  'api-unit-validation': 'small',
  'api-e2e-validation': 'small',
  'delivery-validation': 'small',
};

test('browser acceptance is the only build job on medium', () => {
  const mediumJobs = Object.entries(circle.jobs)
    .filter(([, job]) => job.resource_class === 'medium')
    .map(([name]) => name);
  assert.deepEqual(mediumJobs, ['member-browser-validation']);
});

test('every build job preserves exact checkout, pins, frozen install and cache scope', () => {
  const buildJobs = Object.entries(circle.jobs).filter(([name]) =>
    validationJobs.includes(name) || name === 'candidate-catalog');
  assert.deepEqual(buildJobs.map(([name]) => name).sort(),
    [...validationJobs, 'candidate-catalog'].sort());

  for (const [name, job] of buildJobs) {
    assert.equal(job.resource_class, expectedResourceClasses[name],
      `${name} must use its measured resource class`);
    assert.deepEqual(job.parameters.use_feature_cache, { type: 'boolean', default: false });

    const commands = commandsOf(job);
    assert.match(commands, /test "\$actual" = "\$CIRCLE_SHA1"/, `${name} must verify the exact revision`);
    assert.match(commands, /git rev-parse HEAD/, `${name} must read the checked-out revision`);
    assert.match(commands, /test -n "\$\{CIRCLE_SHA1:-\}"/, `${name} must require CIRCLE_SHA1`);
    assert.match(commands, /test "\$\(node --version\)" = "v24\.18\.0"/, `${name} must assert Node`);
    assert.match(commands, /test "\$\(pnpm --version\)" = "11\.15\.0"/, `${name} must assert pnpm`);
    assert.equal([...commands.matchAll(/corepack prepare pnpm@11\.15\.0 --activate/g)].length,
      name === 'delivery-validation' ? 1 : 0, `${name} must activate pnpm only for temporary delivery fixtures`);
    assert.match(commands, /pnpm install --frozen-lockfile/, `${name} must install frozen`);
    assert.match(commands, /store-dir \/tmp\/pnpm-store/);
    assert.doesNotMatch(commands, /pnpm check(\s|$)/, `${name} must not run the serial aggregate`);
    assert.doesNotMatch(JSON.stringify(job),
      /GITLAB_API_TOKEN|DATABASE_URL|MIGRATION_DATABASE_URL|SOPS_AGE_KEY|VERCEL_TOKEN|SUPABASE_SERVICE_ROLE_KEY|SUPABASE_ANON_KEY/,
      `${name} must not receive hosted credentials`);

    const steps = stepsOf(job, true);
    const restoreIndex = steps.findIndex(step => step.restore_cache);
    const installIndex = steps.findIndex(step => step.run?.command.startsWith('pnpm install --frozen-lockfile'));
    assert.ok(restoreIndex >= 0 && restoreIndex < installIndex, `${name} must restore before install`);
    const keys = steps[restoreIndex].restore_cache.keys;
    assert.equal(keys.length, 1, `${name} has no cross-scope fallback`);
    assert.match(keys[0], /pnpm-v2-untrusted-\{\{ \.Branch \}\}/);
    assert.match(keys[0], /checksum "package\.json"/);
    assert.match(keys[0], /checksum "pnpm-lock\.yaml"/);
    // The pnpm workspace file carries the install policy (allowBuilds), so a
    // policy change must invalidate the store rather than reuse stale packages.
    assert.match(keys[0], /checksum "pnpm-workspace\.yaml" \}\}$/,
      `${name} must invalidate the store on the workspace install policy`);
    assert.match(keys[0], /\{\{ arch \}\}/);
    // The download store only: a cached node_modules would bypass the frozen
    // install and its integrity check.
    assert.doesNotMatch(JSON.stringify(job), /node_modules/);
  }

  for (const name of ['web-validation', 'api-unit-validation', 'api-e2e-validation', 'delivery-validation']) {
    assert.equal(circle.jobs[name].docker[0].image, 'node:24.18.0-bookworm');
  }

  const browser = circle.jobs['member-browser-validation'];
  assert.equal(browser.docker[0].image, 'postgres:17.11-bookworm',
    'the browser journey reuses the PostgreSQL image that supplies the runner prerequisites');

  const db = circle.jobs['database-validation'];
  assert.equal(db.docker[0].image, 'postgres:17.11-bookworm');
  assert.ok(db.steps.some(step => step.run?.command.includes('./scripts/db/test-isolated.sh')));
  assert.ok(db.steps.findIndex(step => step.run?.command.includes('git openssh-client')) < db.steps.indexOf('checkout'));
  // The acceptance output is stored, always: a failing job must stay
  // diagnosable from the artifact store, because the job log is not
  // retrievable with the project token.
  const acceptanceLog = db.steps.find(step => step.store_artifacts?.destination === 'database-validation');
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

// The CircleCI run step rejects unknown fields, so an unsupported key is a
// configuration error rather than a working deadline. The permitted fields
// come from the official schema published by CircleCI
// (https://github.com/CircleCI-Public/circleci-yaml-language-server/blob/main/schema.json);
// the run object sets additionalProperties to false.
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
    for (const step of job.steps ? stepsOf(job, true) : []) {
      const run = step.run;
      if (run === undefined || typeof run !== 'object') continue;
      for (const field of Object.keys(run)) {
        assert.ok(permittedRunFields.has(field),
          `${name} declares the unsupported run field "${field}"`);
      }
      // A run-level timeout is the specific rejected form: it looks like a
      // deadline but the schema refuses it, so it must never be required.
      assert.equal(run.timeout, undefined,
        `${name} must not declare a run-level timeout`);
    }
  }
});

// Configuration checks for the declared Member browser job. They prove the
// declaration, its prerequisites and its failure propagation; they do not
// claim that the browser journey is correct or that it has run in CircleCI.
test('member-browser-validation reuses the Member runner after the e2e checks', () => {
  const job = circle.jobs['member-browser-validation'];
  assert.ok(job, 'the Member browser job exists');
  assert.equal(job.parallelism, '<< parameters.shards >>');
  assert.deepEqual(job.parameters.shards, { type: 'integer', default: 1 });
  const commands = commandsOf(job);

  // Both validation workflows must declare it, and the gate must depend on it;
  // the exact job-set contract above also fails if either list loses a job.
  for (const name of ['pilot-validation', 'protected-branch-validation']) {
    assert.ok(jobNamesOf(circle.workflows[name]).includes('member-browser-validation'),
      `${name} must declare the Member browser job`);
    assert.ok(parametersOf(circle.workflows[name], 'validation-gate').requires
      .includes('member-browser-validation'), `${name} gate must require it`);
  }

  // Prerequisites are declared and checked, not assumed from the image.
  assert.match(commands, /\/usr\/lib\/postgresql\/17\/bin\/initdb/);
  assert.match(commands, /\/usr\/lib\/postgresql\/17\/bin\/pg_ctl/);
  assert.match(commands, /pnpm exec playwright install --with-deps chromium/,
    'the browser runtime is installed explicitly');

  const prereqStep = job.steps.find(step => step.run?.command.includes('playwright install --with-deps chromium'));
  assert.ok(prereqStep, 'the job has a prerequisite step');
  assert.equal(prereqStep.run.no_output_timeout, '20m');
  // The run schema has no total-duration field, so the deadline is a
  // command-level GNU timeout with a bounded termination grace.
  assert.equal(prereqStep.run.timeout, undefined,
    'the CircleCI run schema rejects a run-level timeout field');
  assert.match(prereqStep.run.command, /timeout --signal=TERM --kill-after=30s 25m env/,
    'the prerequisite command carries a supported 25m deadline');
  assert.match(prereqStep.run.command, /DEBIAN_FRONTEND=noninteractive/);
  assert.match(prereqStep.run.command, /playwright install --with-deps chromium <\/dev\/null/);

  // The dedicated e2e checks are declared, and the journey runs after them.
  const lint = commands.indexOf('pnpm lint:e2e');
  const typecheck = commands.indexOf('pnpm typecheck:e2e');
  const runner = commands.indexOf('bash tests/e2e/member-permissions/run.sh');
  assert.match(commands, /if \[ "\$\{CIRCLE_NODE_INDEX:-0\}" = 0 \]; then\s+pnpm lint:e2e/);
  assert.ok(lint >= 0, 'the job declares pnpm lint:e2e');
  assert.ok(typecheck >= 0, 'the job declares pnpm typecheck:e2e');
  assert.ok(runner > lint && runner > typecheck,
    'the browser journey runs after the dedicated e2e lint and typecheck');

  // The runner is the existing one, and its failure cannot become success.
  const runnerStep = job.steps.find(step => step.run?.command.includes('tests/e2e/member-permissions/run.sh'));
  assert.ok(runnerStep, 'the job invokes the existing Member browser runner');
  assert.match(runnerStep.run.command, /CIRCLE_NODE_TOTAL:-1/);
  assert.match(runnerStep.run.command, /--shard=\$\(\(node_index \+ 1\)\)\/\$node_total/);
  assert.match(runnerStep.run.command, /run\.sh "\$\{shard_args\[@\]\}"/);
  assert.match(runnerStep.run.command, /set -eu/);
  assert.doesNotMatch(runnerStep.run.command, /\|\|\s*true/);
  assert.equal(runnerStep.run.no_output_timeout, '30m', 'the journey has a bounded no-output timeout');
  assert.equal(runnerStep.run.timeout, undefined,
    'the CircleCI run schema rejects a run-level timeout field');
  assert.match(runnerStep.run.command,
    /timeout --signal=TERM --kill-after=30s 45m \\\n\s+bash tests\/e2e\/member-permissions\/run\.sh/,
    'the journey command carries a supported 45m deadline in front of the runner');
  // The runner, its account and its inputs stay the declared ones.
  assert.match(runnerStep.run.command, /runuser -u postgres -- env/);
  assert.match(runnerStep.run.command, /HOME=\/tmp\/member-browser-home/);
  assert.match(runnerStep.run.command, /PLAYWRIGHT_BROWSERS_PATH=\/tmp\/playwright-browsers/);
  assert.match(runnerStep.run.command, /E2E_ARTIFACT_ROOT=\/tmp\/member-browser-artifacts/);
  assert.match(runnerStep.run.command, /bash tests\/e2e\/member-permissions\/run\.sh/);
  assert.equal(runnerStep.run.when, undefined);
  assert.equal(job.docker[0].user, undefined);
  assert.doesNotMatch(JSON.stringify(job), /continue[-_]on[-_]error/,
    'no success conversion for runner or prerequisite failure');

  // Diagnostics are stored even when the journey fails.
  const artifacts = job.steps.find(step => step.store_artifacts);
  assert.ok(artifacts, 'the job stores its browser report');
  assert.equal(artifacts.store_artifacts.when, 'always');
  assert.equal(artifacts.store_artifacts.path, '/tmp/member-browser-public');
  assert.match(commands, /scripts\/qa\/public-receipt.mjs/);
  assert.ok(!job.steps.some(step => step.store_artifacts?.path === '/tmp/member-browser-artifacts'));

  // The journey runs as the unprivileged account because initdb rejects root.
  assert.match(commands, /chown -R postgres:postgres \/workspace\/gymtrack/);
  assert.doesNotMatch(commands, /chmod 777/);
  assert.match(commands, /runuser -u postgres -- env/);
});

test('web-validation runs lint, typecheck, test and build for web only', () => {
  const commands = commandsOf(circle.jobs['web-validation']);
  for (const command of ['pnpm --filter web lint', 'pnpm --filter web typecheck',
    'pnpm --filter web test', 'pnpm --filter web build']) {
    assert.ok(commands.includes(command), `web-validation must run ${command}`);
  }
  assert.doesNotMatch(commands, /--filter api/);
  assert.doesNotMatch(commands, /test:e2e/);
  assert.doesNotMatch(commands, /test:delivery/);
});

test('api-unit-validation runs lint, tsc --noEmit, unit tests and build', () => {
  const commands = commandsOf(circle.jobs['api-unit-validation']);
  for (const command of ['pnpm --filter api lint', 'pnpm --filter api exec tsc --noEmit',
    'pnpm --filter api test', 'pnpm --filter api build']) {
    assert.ok(commands.includes(command), `api-unit-validation must run ${command}`);
  }
  assert.doesNotMatch(commands, /test:e2e/);
  assert.doesNotMatch(commands, /--filter web/);
});

test('api-e2e-validation runs only the API HTTP suite', () => {
  const commands = commandsOf(circle.jobs['api-e2e-validation']);
  assert.ok(commands.includes('pnpm --filter api test:e2e'));
  assert.doesNotMatch(commands, /pnpm --filter api test$/m);
  assert.doesNotMatch(commands, /--filter web/);
});

test('delivery-validation runs the contract, delivery suite and migration history', () => {
  const commands = commandsOf(circle.jobs['delivery-validation']);
  assert.match(commands, /apt-get install -y -qq python3-yaml/);
  assert.ok(commands.includes('pnpm check:contract'));
  assert.ok(commands.includes('pnpm test:delivery'));
  assert.match(commands, /if \[ "\$\(git rev-parse --is-shallow-repository\)" = true \]; then\s+git fetch --no-tags --unshallow origin/);
  assert.match(commands, /git fetch --no-tags origin \+refs\/heads\/develop:refs\/ci\/history\/develop \+refs\/heads\/main:refs\/ci\/history\/main/);
  assert.match(commands, /node scripts\/db\/check-history\.mjs --prefetched develop main/);
  assert.doesNotMatch(commands, /--filter (web|api)/);
});

test('cache writers store only the pnpm store and versioned browser downloads', () => {
  const saves = Object.entries(circle.jobs)
    .flatMap(([name, job]) => (job.steps ? stepsOf(job, true) : []).filter(step => step.save_cache).map(step => ({ name, step })));
  assert.equal(saves.length, 2);
  const { name, step } = saves.find(value => value.name === 'web-validation');
  assert.equal(name, 'web-validation');

  const web = stepsOf(circle.jobs['web-validation'], true);
  const installIndex = web.findIndex(item => item.run?.command === 'pnpm install --frozen-lockfile');
  const saveIndex = web.findIndex(item => item.save_cache);
  assert.ok(saveIndex > installIndex, 'the writer saves after a successful install');
  assert.deepEqual(step.save_cache.paths, ['/tmp/pnpm-store']);

  const restoreKeys = web.find(item => item.restore_cache).restore_cache.keys;
  assert.equal(step.save_cache.key, restoreKeys[0], 'the writer uses the restored key, not a new one');
  assert.deepEqual(circle.jobs['web-validation'].retention, { caches: '7d' },
    'the store writer declares job-level cache retention');
  const browser = circle.jobs['member-browser-validation'];
  const browserSave = saves.find(value => value.name === 'member-browser-validation').step.save_cache;
  const browserSteps = stepsOf(browser, true);
  const browserRestore = browserSteps.find(item => item.restore_cache?.keys[0].startsWith('chromium-v1')).restore_cache;
  assert.deepEqual(browserSave.paths, ['/tmp/playwright-browsers']);
  assert.deepEqual(browserRestore.keys, [browserSave.key]);
  assert.match(browserSave.key, /chromium-v1-untrusted-.*\.Branch.*postgres17\.11-bookworm.*arch.*checksum "\/tmp\/member-playwright-version"/);
  assert.match(commandsOf(browser), /require\('@playwright\/test\/package.json'\).version/);
  assert.match(commandsOf(browser), /await chromium.launch\(\)/);
  const readiness = browserSteps.findIndex(item => item.run?.command.includes('await chromium.launch()'));
  assert.ok(browserSteps.findIndex(item => item.save_cache) > readiness);
  assert.deepEqual(browser.retention, { caches: '7d' });
  for (const name of Object.keys(circle.jobs)) {
    if (['web-validation', 'member-browser-validation'].includes(name)) continue;
    assert.equal(circle.jobs[name].retention, undefined,
      `${name} does not write the cache, so it declares no retention`);
  }
});

test('the shared CI bridge accepts only the dispatched run for the exact GitLab revision', () => {
  const sha = 'a'.repeat(40);
  const run = {
    id: 123,
    workflow_id: 435677871,
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_sha: 'b37e639504397dab55aa5665470c4404078f61ac',
    display_title: 'Gymtrack · refs/heads/develop · ' + sha + ' · shared · browser ×4',
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
  };
  const bridge = readFileSync(new URL('../ci/github-shared-validation.mjs', import.meta.url), 'utf8');
  for (const [overrides, expected, error] of [
    [{}, 0, /passed/],
    [{ conclusion: 'failure' }, 1, /did not pass/],
    [{ conclusion: 'cancelled' }, 1, /did not pass/],
    [{ display_title: 'another revision' }, 1, /identity did not match/],
    [{ head_sha: 'b'.repeat(40) }, 1, /identity did not match/],
    [{ id: 456 }, 1, /identity did not match/],
    [{ run_attempt: 2 }, 1, /did not pass/],
    [{ run_attempt: undefined }, 1, /did not pass/],
  ]) {
    const fixture = `
      import assert from 'node:assert/strict';
      globalThis.fetch = async (url, request) => {
        const actions = 'https://api.github.com/repos/EGA-BUILDS/gymtrack-ci-cd/actions/';
        if (request.method === 'POST') {
          assert.equal(url, actions + 'workflows/435677871/dispatches');
          assert.deepEqual(JSON.parse(request.body), {
            ref: 'main',
            return_run_details: true,
            inputs: {
              source_ref: 'refs/heads/develop', source_sha: process.env.CIRCLE_SHA1,
              validation_profile: 'shared', browser_shards: '4', report_status: 'false',
            },
          });
          return Response.json({workflow_run_id: 123});
        }
        if (url === actions + 'runs/123/attempts/1/jobs?per_page=100') {
          assert.equal(${JSON.stringify(expected)}, 0);
          const names = [
            'plan', 'web-validation', 'api-unit-validation', 'database-validation',
            ...[1, 2, 3, 4].map(shard => 'member-browser-validation (' + shard + '/4)'),
            'validation-gate', 'api-e2e-validation', 'delivery-validation', 'candidate-catalog', 'publish-gitlab-status',
          ];
          const jobs = names.map(name => ({
            name, status: 'completed', conclusion: ['api-e2e-validation', 'delivery-validation', 'candidate-catalog', 'publish-gitlab-status'].includes(name) ? 'skipped' : 'success',
          }));
          return Response.json({total_count: jobs.length, jobs});
        }
        assert.equal(url, actions + 'runs/123');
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

test('database skip can only halt a feature job and follows publication of its verdict', () => {
  const db = circle.jobs['database-validation'];
  const feature = stepsOf(db, true);
  const classify = feature.findIndex(step => step.run?.command.includes('database-validation-diff.sh'));
  const receipt = feature.findIndex(step => step.store_artifacts?.destination === 'database-skip-receipt');
  const halt = feature.findIndex(step => step.run?.command.includes('step halt'));
  const toolchain = feature.findIndex(step => step.run?.name === 'Install pinned application toolchain');
  assert.ok(classify > 0 && classify < receipt && receipt < halt && halt < toolchain);
  const protectedCommands = stepsOf(db, false).map(step => step.run?.command).join('\n');
  assert.doesNotMatch(protectedCommands, /database-validation-diff|step halt/);
  assert.match(protectedCommands, /test-isolated\.sh/);
  assert.ok(jobNamesOf(circle.workflows['develop-shared-validation']).includes('github-shared-validation'));
});
