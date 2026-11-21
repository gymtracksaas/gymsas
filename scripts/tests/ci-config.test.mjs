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

function commandsOf(job) {
  return flattenedSteps(job).filter(step => step.run).map(step => step.run.command).join('\n');
}

// Conditional steps are part of the declared job, so every check below sees the
// compiled branches instead of only the top-level entries.
function flattenedSteps(job) {
  const steps = [];
  const visit = list => {
    for (const step of list ?? []) {
      steps.push(step);
      const branch = step.when ?? step.unless;
      if (branch) visit(branch.steps);
    }
  };
  visit(job.steps);
  return steps;
}

// The restore step the job uses for each cache scope. A scope branch is a
// `when`/`unless` step whose condition compares the cache_scope parameter.
function cacheRestores(job, prefix) {
  const selected = directive => (job.steps ?? [])
    .filter(step => step[directive]?.condition?.equal?.[1] === 'untrusted')
    .flatMap(step => step[directive].steps)
    .filter(step => step.restore_cache?.keys?.some(key => key.startsWith(prefix)));
  return { untrusted: selected('when'), protected: selected('unless') };
}

function jobNamesOf(workflow) {
  return workflow.jobs.map(job => Object.keys(job)[0]);
}

function parametersOf(workflow, name) {
  return workflow.jobs.find(job => Object.keys(job)[0] === name)[name];
}

test('native GitLab execution stays disabled for every event', () => {
  assert.deepEqual(gitlab.workflow.rules, [{ when: 'never' }]);
  const jobs = Object.entries(gitlab).filter(([name]) => name !== 'workflow');
  assert.equal(jobs.length, 1, 'keep only the nonexecuting external CI marker');
  for (const [, job] of jobs) assert.deepEqual(job.rules, [{ when: 'never' }]);
});

test('Vercel web and API disable Git deployments from main while preserving other branches', () => {
  for (const app of ['web', 'api']) {
    const config = JSON.parse(readFileSync(new URL(`../../apps/${app}/vercel.json`, import.meta.url), 'utf8'));
    assert.deepEqual(config.git?.deploymentEnabled, { main: false }, app);
  }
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

test('validation-gate is a no-op job requiring exactly the six validation jobs', () => {
  const gate = circle.jobs['validation-gate'];
  assert.deepEqual(gate, { type: 'no-op' },
    'the gate must consume no compute: no steps, resource class or cache parameters');

  for (const [name, expectedScope] of [
    ['pilot-validation', 'untrusted'],
    ['protected-branch-validation', 'protected'],
  ]) {
    const parameters = parametersOf(circle.workflows[name], 'validation-gate');
    assert.ok(parameters, `${name} must invoke the gate`);
    assert.deepEqual(Object.keys(parameters), ['requires'], 'the gate takes only a requires list');
    assert.deepEqual([...parameters.requires].sort(), [...validationJobs].sort(),
      `${name} gate must require every validation job`);
    assert.equal(new Set(parameters.requires).size, validationJobs.length,
      `${name} gate must not repeat a requirement`);
    assert.equal(parameters.filters, undefined);
    assert.equal(parameters.when, undefined);
    assert.equal(parameters.cache_scope, undefined, 'the gate is not a cache-aware build job');
    assert.equal(parameters.context, undefined);

    for (const job of jobNamesOf(circle.workflows[name])) {
      const jobParameters = parametersOf(circle.workflows[name], job);
      assert.equal(jobParameters.filters, undefined, `${job} must stay mandatory`);
      assert.equal(jobParameters.when, undefined, `${job} must stay mandatory`);
      assert.equal(jobParameters.context, undefined);
      if (job === 'validation-gate') continue;
      assert.equal(jobParameters.cache_scope, expectedScope, `${job} must use the workflow cache scope`);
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
  const db = circle.jobs['database-validation'];
  assert.ok(db.steps.some(step => step.run?.command.includes('./scripts/db/test-isolated.sh')));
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

// Every job installs exactly the workspace subset its commands use. The store
// cache is shared, so a narrower install still reads the packages it needs from
// the same writer.
const expectedInstalls = {
  'web-validation': 'pnpm install --frozen-lockfile',
  'api-unit-validation': "pnpm install --filter 'api...' --frozen-lockfile",
  'api-e2e-validation': "pnpm install --filter 'api...' --frozen-lockfile",
  'delivery-validation': 'pnpm install --filter gymsas --frozen-lockfile',
  'database-validation': 'pnpm install --frozen-lockfile',
  'member-browser-validation': 'pnpm install --frozen-lockfile',
  'candidate-catalog': 'pnpm install --frozen-lockfile',
};

test('every build job preserves exact checkout, pins, frozen install and cache scope', () => {
  const buildJobs = Object.entries(circle.jobs).filter(([name]) => name !== 'validation-gate');
  assert.deepEqual(buildJobs.map(([name]) => name).sort(),
    [...validationJobs, 'candidate-catalog'].sort());

  for (const [name, job] of buildJobs) {
    assert.equal(job.resource_class, expectedResourceClasses[name],
      `${name} must use its measured resource class`);
    assert.deepEqual(job.parameters.cache_scope.enum, ['untrusted', 'protected']);
    assert.equal(job.parameters.cache_scope.default, 'untrusted');

    const commands = commandsOf(job);
    assert.match(commands, /test "\$actual" = "\$CIRCLE_SHA1"/, `${name} must verify the exact revision`);
    assert.match(commands, /git rev-parse HEAD/, `${name} must read the checked-out revision`);
    assert.match(commands, /test -n "\$\{CIRCLE_SHA1:-\}"/, `${name} must require CIRCLE_SHA1`);
    assert.match(commands, /corepack prepare pnpm@11\.15\.0 --activate/, `${name} must pin pnpm`);
    assert.match(commands, /test "\$\(pnpm --version\)" = "11\.15\.0"/, `${name} must assert pnpm`);
    assert.match(commands, /store-dir \/tmp\/pnpm-store/);
    assert.doesNotMatch(commands, /pnpm check(\s|$)/, `${name} must not run the serial aggregate`);
    assert.doesNotMatch(JSON.stringify(job),
      /GITLAB_API_TOKEN|DATABASE_URL|MIGRATION_DATABASE_URL|SOPS_AGE_KEY|VERCEL_TOKEN|SUPABASE_SERVICE_ROLE_KEY|SUPABASE_ANON_KEY/,
      `${name} must not receive hosted credentials`);

    const steps = flattenedSteps(job);
    const installCommand = expectedInstalls[name];
    const restoreIndex = steps.findIndex(step => step.restore_cache);
    const installIndex = steps.findIndex(step => step.run?.command === installCommand);
    assert.ok(installIndex >= 0, `${name} must run ${installCommand}`);
    assert.ok(restoreIndex >= 0 && restoreIndex < installIndex, `${name} must restore before install`);

    const restores = cacheRestores(job, 'pnpm-v2-');
    assert.equal(restores.untrusted.length, 1, `${name} restores the store once for an untrusted branch`);
    assert.equal(restores.protected.length, 1, `${name} restores the store once for a protected branch`);
    const keys = restores.untrusted[0].restore_cache.keys;
    const protectedKeys = restores.protected[0].restore_cache.keys;
    // An untrusted branch may read the trusted develop store after its own
    // key; the fallback is exactly the develop writer key, never a new one.
    assert.equal(keys.length, 2, `${name} falls back to the trusted develop store`);
    assert.match(keys[0], /pnpm-v2-<< parameters\.cache_scope >>-\{\{ \.Branch \}\}/);
    assert.match(keys[0], /checksum "package\.json"/);
    assert.match(keys[0], /checksum "pnpm-lock\.yaml"/);
    // The pnpm workspace file carries the install policy (allowBuilds), so a
    // policy change must invalidate the store rather than reuse stale packages.
    assert.match(keys[0], /checksum "pnpm-workspace\.yaml" \}\}$/,
      `${name} must invalidate the store on the workspace install policy`);
    assert.match(keys[0], /\{\{ arch \}\}/);
    assert.equal(keys[1], keys[0].replace('<< parameters.cache_scope >>-{{ .Branch }}', 'protected-develop'),
      `${name} may only read the trusted develop store`);
    // A protected branch keeps its exact single branch key: it never reads an
    // untrusted store, and it never inherits the develop fallback.
    assert.deepEqual(protectedKeys, [keys[0]],
      `${name} must keep one branch-scoped key for a protected branch`);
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
    for (const step of flattenedSteps(job)) {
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
  assert.ok(lint >= 0, 'the job declares pnpm lint:e2e');
  assert.ok(typecheck >= 0, 'the job declares pnpm typecheck:e2e');
  assert.ok(runner > lint && runner > typecheck,
    'the browser journey runs after the dedicated e2e lint and typecheck');

  // The runner is the existing one, and its failure cannot become success.
  const runnerStep = job.steps.find(step => step.run?.command.includes('tests/e2e/member-permissions/run.sh'));
  assert.ok(runnerStep, 'the job invokes the existing Member browser runner');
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

test('web-validation runs the standalone typecheck before the build opts out of repeating it', () => {
  const steps = flattenedSteps(circle.jobs['web-validation']);
  const typecheck = steps.findIndex(step => step.run?.command === 'pnpm --filter web typecheck');
  const builds = steps.filter(step => step.run?.name === 'Build web');
  assert.equal(builds.length, 1, 'web-validation has one web build');
  const build = builds[0];
  assert.ok(typecheck >= 0 && steps.indexOf(build) > typecheck,
    'the build runs only after the standalone typecheck passed');
  assert.deepEqual(build.run.environment, { GYMTRACK_SKIP_BUILD_TYPECHECK: '1' },
    'the build skips only its duplicate type check');

  // The opt-out is scoped to that one step: no other job may disable build
  // type checking, and the build itself stays fully checked by default.
  for (const [name, job] of Object.entries(circle.jobs)) {
    if (name === 'web-validation') continue;
    for (const step of flattenedSteps(job)) {
      assert.equal(step.run?.environment?.GYMTRACK_SKIP_BUILD_TYPECHECK, undefined,
        `${name} must keep build type checking`);
    }
  }
  const nextConfig = readFileSync(new URL('../../apps/web/next.config.mts', import.meta.url), 'utf8');
  assert.match(nextConfig,
    /ignoreBuildErrors:\s*process\.env\.GYMTRACK_SKIP_BUILD_TYPECHECK === "1"/,
    'a local or Vercel build keeps full type checking unless the CI step opts out');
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
  // scripts/tests/qa-preflight.test.mjs loads the root @playwright/test, so the
  // root project's frozen install is required; the web and API workspaces are
  // not installed for this job.
  assert.ok(commands.includes('pnpm install --filter gymsas --frozen-lockfile'));
  assert.ok(commands.includes('pnpm check:contract'));
  assert.ok(commands.includes('pnpm test:delivery'));
  assert.match(commands, /if \[ "\$\(git rev-parse --is-shallow-repository\)" = true \]; then\s+git fetch --no-tags --unshallow origin/);
  assert.match(commands, /git fetch --no-tags origin \+refs\/heads\/develop:refs\/ci\/history\/develop \+refs\/heads\/main:refs\/ci\/history\/main/);
  assert.match(commands, /node scripts\/db\/check-history\.mjs --prefetched develop main/);
  assert.doesNotMatch(commands, /--filter (web|api)/);
});

test('cache writers store only the pnpm store and versioned browser downloads', () => {
  const saves = Object.entries(circle.jobs)
    .flatMap(([name, job]) => (job.steps ?? []).filter(step => step.save_cache).map(step => ({ name, step })));
  assert.equal(saves.length, 2);
  const { name, step } = saves.find(value => value.name === 'web-validation');
  assert.equal(name, 'web-validation');

  const web = circle.jobs['web-validation'];
  const webSteps = flattenedSteps(web);
  const installIndex = webSteps.findIndex(item => item.run?.command === 'pnpm install --frozen-lockfile');
  const saveIndex = webSteps.findIndex(item => item.save_cache);
  assert.ok(saveIndex > installIndex, 'the writer saves after a successful install');
  assert.deepEqual(step.save_cache.paths, ['/tmp/pnpm-store']);

  const restoreKeys = cacheRestores(web, 'pnpm-v2-').untrusted[0].restore_cache.keys;
  assert.equal(step.save_cache.key, restoreKeys[0],
    'the writer saves the branch key, never the read-only develop fallback');
  assert.deepEqual(circle.jobs['web-validation'].retention, { caches: '7d' },
    'the store writer declares job-level cache retention');
  const browser = circle.jobs['member-browser-validation'];
  const browserSave = saves.find(value => value.name === 'member-browser-validation').step.save_cache;
  const browserRestores = cacheRestores(browser, 'chromium-v1-');
  assert.deepEqual(browserSave.paths, ['/tmp/playwright-browsers']);
  assert.deepEqual(browserRestores.protected[0].restore_cache.keys, [browserSave.key],
    'a protected branch reads only its own Chromium key');
  assert.deepEqual(browserRestores.untrusted[0].restore_cache.keys,
    [browserSave.key, browserSave.key.replace('<< parameters.cache_scope >>-{{ .Branch }}', 'protected-develop')],
    'an untrusted branch may fall back to the trusted develop Chromium build');
  assert.match(browserSave.key, /cache_scope.*\.Branch.*postgres17\.11-bookworm.*arch.*checksum "\/tmp\/member-playwright-version"/);
  assert.match(commandsOf(browser), /require\('@playwright\/test\/package.json'\).version/);
  assert.match(commandsOf(browser), /await chromium.launch\(\)/);
  const browserSteps = flattenedSteps(browser);
  const readiness = browserSteps.findIndex(item => item.run?.command.includes('await chromium.launch()'));
  assert.ok(browserSteps.findIndex(item => item.save_cache) > readiness);
  assert.deepEqual(browser.retention, { caches: '7d' });
  for (const name of Object.keys(circle.jobs)) {
    if (['web-validation', 'member-browser-validation'].includes(name)) continue;
    assert.equal(circle.jobs[name].retention, undefined,
      `${name} does not write the cache, so it declares no retention`);
  }
});

test('cache writes stay branch-scoped so no scope can seed a protected key', () => {
  const writers = Object.entries(circle.jobs)
    .flatMap(([name, job]) => (job.steps ?? []).filter(step => step.save_cache)
      .map(step => ({ name, save: step.save_cache })));
  assert.deepEqual(writers.map(writer => writer.name).sort(),
    ['member-browser-validation', 'web-validation']);
  for (const { name, save } of writers) {
    assert.match(save.key, /<< parameters\.cache_scope >>-\{\{ \.Branch \}\}/,
      `${name} writes only its own scope and branch key`);
    assert.doesNotMatch(save.key, /protected-develop/,
      `${name} never writes the trusted develop store`);
  }
});
