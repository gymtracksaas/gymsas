import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { isAbsolute, relative, resolve, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { pnpmPath } from '../qa/pnpm-path.mjs';
import { bashPath } from '../db/bash-path.mjs';
import { git, resolveCommit } from './local-git.mjs';

const require = createRequire(import.meta.url);

const root = resolve(import.meta.dirname, '../..');
const comparePaths = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const usage = `node scripts/dev/checks-changed.mjs [--plan] [--json] [--base origin/develop]
  [--smart [--quick | --final]] [--with-lint] [--test repo/relative/test-file]... [--name test-name-regex]
  [--project playwright-project] [--reuse-build | --rebuild] [--ephemeral-ports] [--parallel-builds]
  [--timeout-ms 600000]
Runs changed and related focused tests, or explicit --test selections. Full suites stay in CI.
Smart defaults to final verification. --quick defers lint, manifest, DB, browser and fixture builds.
--name narrows cases within the selected files. --plan never installs or runs checks.`;

export function resolveMergeBase(cwd, base) {
  try {
    return git(cwd, ['merge-base', '--', 'HEAD', resolveCommit(cwd, base)]).trim();
  } catch (error) {
    throw new Error(`Cannot resolve Git merge base against ${base}: ${error.message}`);
  }
}

export function changedPaths(cwd, base) {
  const mergeBase = resolveMergeBase(cwd, base);
  const paths = new Set();
  try {
    for (const args of [
      ['diff', '--name-only', '-z', '--no-renames', mergeBase, 'HEAD', '--'],
      ['diff', '--cached', '--name-only', '-z', '--no-renames', 'HEAD', '--'],
      ['diff', '--name-only', '-z', '--no-renames', '--'],
      ['ls-files', '--others', '--exclude-standard', '-z'],
    ]) for (const path of git(cwd, args).split('\0').filter(Boolean)) paths.add(path);
  } catch (error) {
    throw new Error(`Cannot read Git changes against ${base}: ${error.message}`);
  }
  return { mergeBase, paths: [...paths].sort(comparePaths) };
}

const serverBoundaryTest = 'apps/web/test-support/server-boundary.test.mjs';
const databaseSecurityTest = 'apps/api/test/database-security.integration.test.ts';

export function testKind(path) {
  if (/^scripts\/.+\.test\.mjs$/.test(path)) return 'node';
  if (/^apps\/web\/src\/.+\.test\.mjs$/.test(path)) return 'web';
  if (path === serverBoundaryTest) return 'node';
  if (/^apps\/api\/test\/.+\.integration\.test\.ts$/.test(path)) return 'database';
  if (/^apps\/api\/.+\.e2e-spec\.ts$/.test(path)) return 'http';
  if (/^apps\/api\/.+\.spec\.ts$/.test(path)) return 'api';
  if (/^tests\/e2e\/.+\.spec\.ts$/.test(path)) return 'playwright';
  return null;
}

export function explicitPath(cwd, input) {
  const path = resolve(cwd, input);
  const local = relative(cwd, path);
  if (!local || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) throw new Error(`Test must be inside the repository: ${input}`);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`Test file is missing: ${input}`);
  const actual = relative(realpathSync(cwd), realpathSync(path));
  if (actual === '..' || actual.startsWith(`..${sep}`) || isAbsolute(actual)) throw new Error(`Test resolves outside the repository: ${input}`);
  return local.split(sep).join('/');
}

const scriptCompanionTests = {
  'scripts/qa/prove-journey.mjs': ['scripts/tests/journey-results.test.mjs', 'scripts/tests/run-journeys.test.mjs'],
  'scripts/qa/run-journeys.mjs': ['scripts/tests/run-journeys.test.mjs'],
  'scripts/qa/build-provenance.mjs': ['scripts/tests/build-provenance.test.mjs'],
  'scripts/qa/journey-environment.mjs': ['scripts/tests/journey-environment.test.mjs'],
  'scripts/qa/journey-results.mjs': ['scripts/tests/journey-results.test.mjs'],
  'scripts/qa/check-journey-rules.mjs': ['scripts/tests/journey-rules.test.mjs'],
  'scripts/qa/public-receipt.mjs': ['scripts/tests/public-receipt.test.mjs'],
  'scripts/delivery/install-tools.sh': ['scripts/delivery/policy-installation.test.mjs'],
  'scripts/delivery/privileged-entry.mjs': ['scripts/delivery/privileged-entry.test.mjs', 'scripts/delivery/policy-installation.test.mjs'],
  'scripts/delivery/state-store.mjs': ['scripts/delivery/state-store.test.mjs', 'scripts/delivery/state-store-cli.test.mjs', 'scripts/delivery/state-store-review-regression.test.mjs'],
  'scripts/delivery/state-store-cli.mjs': ['scripts/delivery/state-store-cli.test.mjs', 'scripts/delivery/state-store.test.mjs', 'scripts/delivery/state-store-review-regression.test.mjs'],
  'scripts/delivery/evidence-collector.mjs': ['scripts/delivery/evidence-collection-integration.test.mjs'],
  'scripts/delivery/circleci-collector.mjs': ['scripts/delivery/evidence-collection-integration.test.mjs'],
  'scripts/delivery/gitlab-collector.mjs': ['scripts/delivery/evidence-collection-integration.test.mjs'],
  'scripts/ci/install-node.sh': ['scripts/delivery/policy-installation.test.mjs', 'scripts/tests/ci-config.test.mjs'],
  'scripts/ci/validate-customer-openapi.py': ['scripts/ci/openapi-validation.test.mjs'],
  'scripts/db/test-isolated.sh': ['scripts/db/test-isolated.test.mjs'],
  'scripts/db/manual-dev.mjs': ['scripts/db/manual-dev.test.mjs', 'scripts/db/manual-receipt.test.mjs'],
  'scripts/db/manual-prod.mjs': ['scripts/db/manual-prod.test.mjs', 'scripts/db/manual-receipt.test.mjs', 'scripts/db/cutover-apply.test.mjs'],
  'scripts/delivery/release-guards.mjs': ['scripts/delivery/release-guards.test.mjs', 'scripts/tests/production-release-guard.test.mjs'],
  'scripts/delivery/prod-rollout.mjs': ['scripts/delivery/prod-rollout.test.mjs', 'scripts/delivery/release.test.mjs'],
  'scripts/delivery/release.mjs': ['scripts/delivery/release.test.mjs', 'scripts/db/workflow.test.mjs'],

  'scripts/db/catalog-guard.mjs': ['scripts/db/catalog-guard.test.mjs', 'scripts/db/catalog-selection.test.mjs'],
  'scripts/db/catalog-version.mjs': ['scripts/db/catalog-guard.test.mjs', 'scripts/db/catalog-selection.test.mjs'],
  'scripts/delivery/policy-installation.manifest.json': ['scripts/delivery/policy-installation.test.mjs', 'scripts/tests/ci-config.test.mjs'],
  'scripts/delivery/evidence-contract.mjs': ['scripts/delivery/evidence-collector.test.mjs', 'scripts/delivery/gitlab-collector.test.mjs'],
  'scripts/delivery/evidence-http.mjs': ['scripts/delivery/evidence-collection-integration.test.mjs'],
  'scripts/delivery/helper-input-contract.mjs': ['scripts/delivery/privileged-entry.test.mjs'],
  'scripts/delivery/lifecycle-contract.mjs': ['scripts/delivery/state-store.test.mjs', 'scripts/delivery/state-store-review-regression.test.mjs'],
  'scripts/ci/circleci-evidence.mjs': ['scripts/ci/circleci-inspect.test.mjs', 'scripts/delivery/circleci-collector.test.mjs', 'scripts/delivery/evidence-collector.test.mjs', 'scripts/delivery/evidence-contract.test.mjs'],
  'scripts/ci/circleci-inspect.mjs': ['scripts/ci/circleci-inspect.test.mjs'],
  'scripts/ci/trusted-process.mjs': ['scripts/db/apply-cutover-prefix.test.mjs', 'scripts/db/manual-receipt.test.mjs', 'scripts/delivery/inputs.test.mjs', 'scripts/delivery/privileged-entry.test.mjs'],
  'scripts/ci/assert-current-head.mjs': ['scripts/db/apply-steps.test.mjs', 'scripts/db/migration-candidate.test.mjs', 'scripts/db/workflow.test.mjs', 'scripts/delivery/coordinator.test.mjs', 'scripts/delivery/inputs.test.mjs', 'scripts/tests/ci.test.mjs', 'scripts/tests/delivery.test.mjs'],
  'scripts/db/assert-current-develop.mjs': ['scripts/db/current-develop.test.mjs'],
  'scripts/db/assert-target.mjs': ['scripts/db/target.test.mjs', 'scripts/db/workflow.test.mjs'],
  'scripts/db/bash-path.mjs': ['scripts/dev/bash-path.test.mjs', 'scripts/db/test-isolated.test.mjs', 'scripts/db/workflow.test.mjs', 'scripts/dev/checks-changed.test.mjs'],
  'scripts/db/apply-cutover-prefix.mjs': ['scripts/db/apply-cutover-lock-scope.test.mjs', 'scripts/db/cutover-apply.test.mjs', 'scripts/db/manual-dev.test.mjs'],
  'scripts/db/cutover-plan.mjs': ['scripts/db/apply-cutover-lock-scope.test.mjs'],
  'scripts/db/apply-migrations.mjs': ['scripts/db/manual-receipt.test.mjs', 'scripts/db/migration-candidate.test.mjs'],
  'scripts/db/apply-steps.mjs': ['scripts/db/migration-candidate.test.mjs'],
  'scripts/db/migration-lock.mjs': ['scripts/db/manual-receipt.test.mjs'],
  'scripts/db/migrate.sh': ['scripts/db/migration-policy.test.mjs', 'scripts/db/workflow.test.mjs', 'scripts/delivery/coordinator.test.mjs', 'scripts/delivery/inputs.test.mjs'],
  'scripts/db/verify-state.mjs': ['scripts/db/catalog-selection.test.mjs', 'scripts/db/customer-database.test.mjs', 'scripts/db/cutover-apply.test.mjs', 'scripts/db/manual-dev.test.mjs', 'scripts/db/manual-prod.test.mjs', 'scripts/db/redact.test.mjs', 'scripts/db/runtime-contract.test.mjs', 'scripts/db/verify-state-boundary-cli.test.mjs', 'scripts/db/verify-state-boundary.test.mjs', 'scripts/db/workflow.test.mjs'],
  'scripts/db/write-context.mjs': ['scripts/db/workflow.test.mjs', 'scripts/delivery/coordinator.test.mjs'],
  'scripts/db/run-cli.mjs': ['scripts/db/redact.test.mjs', 'scripts/db/workflow.test.mjs'],
  'scripts/db/sql-statements.mjs': ['scripts/db/cutover-apply.test.mjs'],
  'scripts/db/local-catalog-generation.mjs': ['scripts/db/catalog-selection.test.mjs'],
  'scripts/db/verify-api-runtime.mjs': ['scripts/db/catalog-selection.test.mjs', 'scripts/db/morocco-clock.test.mjs'],
  'scripts/db/morocco-clock.json': ['scripts/db/morocco-clock.test.mjs'],
  'scripts/dev/run-vitest-files.mjs': ['scripts/dev/checks-changed.test.mjs'],
  'scripts/qa/pnpm-path.mjs': ['scripts/dev/checks-changed.test.mjs'],
};

function siblingTestPath(path) {
  if (/^apps\/api\/src\/.+\.ts$/.test(path)) return path.replace(/\.ts$/, '.spec.ts');
  if (/^apps\/web\/src\/.+\.(?:ts|tsx|mjs)$/.test(path)) return path.replace(/\.(?:ts|tsx|mjs)$/, '.test.mjs');
  if (!/^scripts\/.+\/[^/]+\.(?:mjs|sh)$/.test(path)) return null;
  return path.replace(/\.(?:mjs|sh)$/, '.test.mjs');
}

function autoSelectedTests(paths) {
  const selected = [];
  if (paths.some(path => /(^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/.test(path))) selected.push('scripts/delivery/policy-installation.test.mjs');
  if (paths.some(path => /^\.github\/(?:workflows|actions)\//.test(path) || path === 'scripts/delivery/policy-installation.manifest.json')) selected.push('scripts/tests/ci-config.test.mjs');
  if (paths.includes('apps/web/src/app/globals.css')) selected.push('tests/e2e/member-permissions/theme.spec.ts');
  for (const path of paths) {
    if (testKind(path)) continue;
    const sibling = siblingTestPath(path);
    if (sibling) selected.push(sibling);
    selected.push(...(scriptCompanionTests[path] ?? []));
    if (/^docs\/.*-api.*\.yaml$/.test(path)) selected.push('scripts/ci/openapi-validation.test.mjs');
  }
  return [...new Set(selected)];
}

export function makePlan(cwd, options) {
  const changes = changedPaths(cwd, options.base);
  const final = options.smart && !options.quick;
  if (final && (options.name || options.project)) throw new Error('Use --quick or checks:changed for case/project filters. Final verification cannot narrow discovery.');
  const candidates = options.test.map(path => explicitPath(cwd, path));
  if (final || !options.test.length) {
    for (const path of changes.paths) {
      if (testKind(path) && existsSync(resolve(cwd, path))) candidates.push(explicitPath(cwd, path));
    }
    for (const file of autoSelectedTests(changes.paths)) {
      if (existsSync(resolve(cwd, file))) candidates.push(file);
    }
  }
  const selectedFiles = [...new Set(candidates)].sort(comparePaths);
  const deferred = options.quick ? selectedFiles.filter(path => path === serverBoundaryTest || ['database', 'playwright'].includes(testKind(path))) : [];
  if (deferred.length && options.test.length) throw new Error('Use checks:changed for explicit database, browser or fixture builds.');
  const files = selectedFiles.filter(path => !deferred.includes(path));
  const groups = new Map();
  for (const file of files) {
    const kind = testKind(file);
    if (!kind) throw new Error(`Unsupported test file: ${file}`);
    const group = file === databaseSecurityTest ? file : kind;
    if (!groups.has(group)) groups.set(group, { kind, selected: [] });
    groups.get(group).selected.push(file);
  }
  const jobs = [];
  for (const { kind, selected } of groups.values()) {
    let args;
    let directory = '.';
    let program = 'pnpm';
    if (kind === 'node' || kind === 'web') {
      program = 'node';
      const workers = options.quick && kind === 'web' && selected.length > 1 && availableParallelism() > 1 && process.availableMemory() > 2 ** 31 ? 2 : 1;
      args = ['--experimental-strip-types', ...(kind === 'web' ? ['--import', './apps/web/test-support/server-only-hook.mjs'] : []), '--test', `--test-concurrency=${workers}`, '--test-reporter', resolve(root, 'scripts/dev/focused-test-reporter.mjs'), ...(options.name ? ['--test-name-pattern', options.name] : []), ...selected.map(file => file.replace(/[\[\]*?{}]/g, character => `[${character}]`))];
    } else if (kind === 'playwright') {
      program = 'node';
      args = ['scripts/qa/run-journeys.mjs', ...(options['reuse-build'] ? ['--reuse-build'] : options.rebuild ? ['--rebuild'] : []), ...['ephemeral-ports', 'parallel-builds'].filter(flag => options[flag]).map(flag => `--${flag}`), ...selected.flatMap(file => ['--selected-file', file]), ...selected.map(file => file.split('/').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[/\\\\]') + '$'), ...(options.project ? ['--project', options.project] : []), ...(options.name ? ['--grep', options.name] : [])];
    } else if (kind === 'database') {
      program = 'bash';
      args = ['scripts/db/test-isolated.sh', ...selected.map(file => file.slice('apps/api/'.length)), '--no-file-parallelism', ...(options.name ? ['-t', options.name] : [])];
    } else {
      directory = 'apps/api';
      args = ['exec', 'node', '../../scripts/dev/run-vitest-files.mjs', 'run', '--config', kind === 'http' ? 'vitest.config.e2e.ts' : 'vitest.config.ts', '--no-file-parallelism', ...selected.map(file => file.slice('apps/api/'.length)), ...(options.name ? ['-t', options.name] : [])];
    }
    jobs.push({ files: selected, kind, program, cwd: directory, args });
  }
  const warnings = [];
  if (!options.test.length && !files.length && !deferred.length) warnings.push('No runnable tests selected. Use --test for an existing regression test.');
  if (changes.paths.some(path => !testKind(path) && !path.endsWith('.md'))) warnings.push('Non-test inputs changed. This selection does not prove caller coverage, compilation, browser behavior or database security. Record required focused acceptance separately; full suites stay in CI.');
  const removed = changes.paths.filter(path => testKind(path) && !existsSync(resolve(cwd, path)));
  if (removed.length) warnings.push(`Deleted test files are not runnable: ${removed.join(', ')}`);
  const decisions = commandDecisions(changes.paths, files, { ...options, 'with-lint': final || options['with-lint'] });
  if (options.quick) {
    for (const decision of decisions) {
      if (decision.scope === 'dependencies' && decision.status === 'RUN') decision.status = 'DEFER';
    }
    if (deferred.length) decisions.push({ scope: 'acceptance files', status: 'DEFER', reason: 'Selected by final verification.', commands: deferred });
  }
  if (final && decisions.some(d => d.scope === 'web lint/types' && d.status === 'RUN')) {
    const standards = decisions.find(d => d.scope === 'diff standards');
    if (standards) Object.assign(standards, { status: 'INCLUDED', reason: 'Already run by pnpm lint:web:changed with the same base.', commands: [] });
  }
  const missingScopes = final ? ['api', 'web'].filter(scope =>
    changes.paths.some(path => path.startsWith(`apps/${scope}/src/`) && /\.(?:ts|tsx|mjs)$/.test(path) && !testKind(path)) &&
    !files.some(path => path.startsWith(`apps/${scope}/`) || testKind(path) === 'playwright')
  ) : [];
  if (missingScopes.length) warnings.push(`No tests selected for ${missingScopes.join(', ')}. Add a relevant --test <path> before final verification.`);
  return { missingScopes, planOnly: Boolean(options.plan), base: options.base, mergeBase: changes.mergeBase, changed: changes.paths, files, jobs, decisions, warnings, fullSuites: 'CI only', automaticInstall: false };
}

export const browserJourneys = [
  [/(?:^|[/.-])(?:members|member-list)(?:[/.-]|$)/, 'member-list', true],
  [/(?:^|[/.-])(?:payments|cash)(?:[/.-]|$)/, 'cash-checkout', true],
  [/(?:^|[/.-])(?:memberships|membership-deadlines|deadlines)(?:[/.-]|$)/, 'membership-deadlines', false],
  [/(?:^|[/.-])(?:membership-plans|plans)(?:[/.-]|$)/, 'plan-lifecycle', false],
  [/(?:^|[/.-])(?:auth|session|login|logout|sign-in|proxy)(?:[/.-]|$)/, 'authenticated-interactions', true],
  [/(?:^|[/.-])(?:staff|staff-roles|roles)(?:[/.-]|$)/, 'roles-staff', true],
  [/(?:^|[/.-])(?:sites|first-site)(?:[/.-]|$)/, 'site-management', false],
  [/(?:^|[/.-])(?:admin|platform-admin)(?:[/.-]|$)/, 'admin-directory', true],
];

export function commandDecisions(paths, files, options = {}) {
  const documentation = path => path.endsWith('.md');
  const docsOnly = paths.length > 0 && paths.every(documentation);
  const knownSourceInputs = paths.filter(path => !documentation(path)).every(path => /^(apps\/(api|web)\/|tests\/e2e\/|scripts\/).*\.(mjs|ts|tsx|css)$/.test(path));
  const decisions = [];
  const add = (scope, status, reason, commands = []) => decisions.push({ scope, status, reason, commands });
  add('tests', files.length ? 'RUN' : docsOnly ? 'SKIP' : 'REVIEW', files.length ? 'Run only selected files/cases, grouped by compatible runner.' : docsOnly ? 'Documentation only; review links and commands.' : 'No runnable tests selected. Choose an explicit regression if behavior changed.');
  const manifestInputs = paths.some(path => /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/.test(path));
  const shared = manifestInputs || paths.some(path => /(^|\/)tsconfig[^/]*\.json$/.test(path));
  for (const [scope, prefix, commands] of [
    ['web lint/types', 'apps/web/', ['pnpm lint:web:changed', 'pnpm typecheck:web']],
    ['api lint/types', 'apps/api/', ['pnpm lint:api', 'pnpm typecheck:api']],
    ['browser lint/types', 'tests/e2e/', ['pnpm lint:e2e', 'pnpm typecheck:e2e']],
  ]) {
    const affected = paths.some(path => path.startsWith(prefix) && !path.endsWith('.md')) || (scope.startsWith('browser') && paths.includes('playwright.config.ts'));
    let status = 'REVIEW';
    let reason = shared ? 'Shared dependency/compiler inputs changed; assess affected scopes.' : 'Unknown inputs changed; assess this scope.';
    if (affected) {
      status = options['with-lint'] ? 'RUN' : 'SEPARATE';
      reason = 'Changed files in this scope require focused lint and applicable types.';
    } else if (docsOnly || (!shared && knownSourceInputs)) {
      status = 'SKIP';
      reason = docsOnly ? 'Documentation only.' : 'Known changes are outside this scope.';
    }
    add(scope, status, reason, affected ? commands : []);
  }
  const lintStatus = options['with-lint'] ? 'RUN' : 'SEPARATE';
  for (const [scope, applies, command] of [
    ['diff standards', paths.some(path => /\.(?:[cm]?[jt]s|[jt]sx|css|sh|sql|py|jsonc?|ya?ml)$/.test(path) && !path.startsWith('docs/')), 'pnpm lint:standards'],
    ['test hygiene', paths.some(path => testKind(path) || /(?:\.test|\.spec|-spec)\.[cm]?[jt]sx?$/.test(path)), 'pnpm lint:tests'],
    ['API contract', paths.some(path => /^docs\/[^/]*-api[^/]*\.yaml$/.test(path)), 'pnpm check:contract'],
  ]) {
    if (applies) add(scope, lintStatus, 'Changed files require this check.', [command]);
  }
  const sourcePaths = paths.filter(path => /^apps\/(?:api|web)\/src\//.test(path) && !testKind(path) && /\.(?:[cm]?[jt]s|[jt]sx|css)$/.test(path));
  for (const [area, spec, mobile] of browserJourneys) {
    const file = `tests/e2e/member-permissions/${spec}.spec.ts`;
    if (!sourcePaths.some(path => area.test(path)) || files.includes(file)) continue;
    const command = project => `pnpm checks:changed --test ${file} --project ${project}`;
    add('browser journey recommendation', 'REVIEW', `${spec}.spec.ts ${mobile ? 'also runs' : 'does not run'} in chromium-journey-mobile.`, [
      command('chromium-member-permissions'),
      ...(mobile ? [command('chromium-journey-mobile')] : []),
    ]);
  }
  const browser = files.some(file => testKind(file) === 'playwright');
  const fixtureBuild = files.includes(serverBoundaryTest);
  if (browser) {
    const reason = options['reuse-build']
      ? 'Strict reuse requires verified production outputs; a missing or stale receipt fails the journey.'
      : options.rebuild ? 'Rebuild production API and web outputs before the grouped journey.'
      : 'Reuse API and web independently; rebuild stale targets before the grouped journey.';
    add('builds', options['reuse-build'] ? 'SKIP' : options.rebuild ? 'RUN' : 'CONDITIONAL', reason);
    add('journey prerequisites', 'REQUIRED', 'Matching Playwright project/files/cases, installed dependencies and Chromium, PostgreSQL 17, and free local ports. globals.css can select the theme journey.');
  } else if (!fixtureBuild) {
    add('builds', docsOnly || (files.length && paths.every(path => testKind(path))) ? 'SKIP' : 'REVIEW', docsOnly ? 'Documentation needs no application build.' : 'Unit/HTTP tests use source. Build only when compilation or runtime acceptance requires outputs.');
  }
  if (fixtureBuild) add('fixture builds', 'RUN', 'The server-boundary test invokes Next builds for its fixtures and requires installed Next dependencies.');
  add('dependencies', manifestInputs ? 'RUN' : shared ? 'REVIEW' : 'SKIP', manifestInputs ? 'Manifest or lockfile inputs changed; verify lockfile/manifest consistency without mutating tracked files before push.' : shared ? 'Compiler/toolchain inputs changed. Diagnose dependency state; install only if required.' : 'Do not install routinely. Execution preflight blocks missing/stale dependencies without installing.', manifestInputs ? ['pnpm install --frozen-lockfile --lockfile-only'] : []);
  add('full suites', 'SKIP', 'Run in required CI; broaden locally only for an explicit diagnostic reason.');
  if (!docsOnly && paths.some(path => (/(?:auth|permission|supabase|migration|schema|sql|database)/i.test(path) || /^apps\/api\/src\/(?:members|memberships|membership-plans|membership-deadlines|payments|sites|staff|staff-roles|customer-domain|dashboard-overview|admin-[^/]+|owner-[^/]+|platform-admin|me)\//.test(path)))) add('security/database acceptance', 'REVIEW', 'Select real isolated database and permission/browser proof for the changed boundary; focused tests cannot waive it.');
  const highDriftDocsTrigger = path => /^(?:\.github\/workflows\/|scripts\/(?:ci|db|dev|qa)\/|supabase\/migrations\/|package\.json$|apps\/api\/src\/.*(?:controller|routes?|dto|contracts?)(?:[./-]|$)|apps\/(?:web|api)\/vercel\.json$|docs\/environments\.json$)/.test(path);
  const hasDocUpdate = paths.some(path => documentation(path) || /^docs\/.*-api.*\.yaml$/.test(path) || /^apps\/(?:web|api)\/AGENTS\.md$/.test(path));
  if (!docsOnly && !hasDocUpdate && paths.some(highDriftDocsTrigger)) {
    add('docs impact', 'REVIEW', 'High-drift workflow, CI, migration, command or API module paths changed with no doc update. Check docs/agents/workflow.md#docs-impact-trigger-map and update owning docs in this MR.');
  }
  return decisions;
}

export function assertVitestSelection(report, files, cwd) {
  const selected = new Set(files.map(file => resolve(cwd, file)));
  const unexpected = (report.testResults ?? []).filter(result => !selected.has(resolve(result.name)));
  if (unexpected.length) throw new Error(`Unrequested test files executed: ${unexpected.map(result => result.name).join(', ')}`);
  const passed = new Set((report.testResults ?? []).filter(result => result.assertionResults?.some(test => test.status === 'passed')).map(result => resolve(result.name)));
  const missing = files.filter(file => !passed.has(resolve(cwd, file)));
  if (missing.length) throw new Error(`No test cases passed in selected file(s): ${missing.join(', ')}`);
}

export function runCommand(command, args, { cwd, timeout = 600000, env = process.env, selectedFiles = [], log } = {}) {
  return new Promise((done, reject) => {
    const childEnv = { ...env };
    delete childEnv.NODE_TEST_CONTEXT;
    delete childEnv.GYMTRACK_FOCUSED_FILES;
    if (selectedFiles.length) childEnv.GYMTRACK_FOCUSED_FILES = JSON.stringify(selectedFiles);
    const child = spawn(command, args, { cwd, env: childEnv, stdio: ['inherit', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    for (const [stream, target] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      stream.on('data', data => { target.write(data); if (log) appendFileSync(log, data, { mode: 0o600 }); });
    }
    let stopped = false;
    let signalCode = null;
    const stop = code => {
      if (stopped) return;
      stopped = true;
      signalCode = code;
      if (child.pid) {
        if (process.platform === 'win32') {
          try {
            const windowsDirectory = process.env.SystemRoot || 'C:/Windows';
            if (!win32.isAbsolute(windowsDirectory)) throw new Error('Expected an absolute Windows directory.');
            execFileSync(win32.join(windowsDirectory, 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
          } catch { child.kill(); }
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
      }
    };
    const interrupt = () => stop(130);
    const terminate = () => stop(143);
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    const timer = setTimeout(() => stop(124), timeout);
    const cleanup = () => {
      clearTimeout(timer);
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
    };
    child.once('error', error => { cleanup(); reject(error); });
    child.once('close', code => { cleanup(); done(signalCode ?? code ?? 1); });
  });
}

export async function main(argv) {
  const { values } = parseArgs({ args: argv, options: {
    plan: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' },
    smart: { type: 'boolean' }, quick: { type: 'boolean' }, final: { type: 'boolean' },
    'with-lint': { type: 'boolean' },
    base: { type: 'string', default: 'origin/develop' }, test: { type: 'string', multiple: true, default: [] },
    name: { type: 'string' }, project: { type: 'string' }, 'reuse-build': { type: 'boolean' }, rebuild: { type: 'boolean' },
    'ephemeral-ports': { type: 'boolean' }, 'parallel-builds': { type: 'boolean' },
    'timeout-ms': { type: 'string', default: '600000' },
  } });
  if (values.help) { console.log(usage); return 0; }
  if ((values.quick || values.final) && !values.smart) throw new Error('Use pnpm verify:smart for --quick or --final');
  if (values.quick && (values.final || values['with-lint'])) throw new Error('--quick cannot run with --final or --with-lint');
  if (values.json && !values.plan) throw new Error('--json requires --plan');
  if (values['reuse-build'] && values.rebuild) throw new Error('--reuse-build and --rebuild are mutually exclusive');
  const timeout = Number(values['timeout-ms']);
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647) throw new Error('--timeout-ms must be a positive integer no greater than 2147483647');
  if (values.name) {
    try {
      RegExp(values.name);
    } catch (error) {
      throw new Error(`Invalid --name regex: ${error.message}`, { cause: error });
    }
  }
  const plan = makePlan(root, values);
  if (values.json) console.log(JSON.stringify(plan, null, 2));
  else {
    if (values.plan) console.log('Plan only. No checks executed.');
    console.log(`Selected ${plan.files.length} test file(s) since ${values.base}. Full suites: CI only.`);
    for (const decision of plan.decisions) console.log(`${decision.status} ${decision.scope}: ${decision.reason}${decision.commands.length ? ` Commands: ${decision.commands.join(' ; ')}` : ''}`);
    for (const job of plan.jobs) console.log(JSON.stringify(job));
    for (const warning of plan.warnings) console.log(`NOTICE: ${warning}`);
    if (!values.quick && plan.files.length > 0 && existsSync(resolve(root, 'scripts/test-delta.cjs'))) {
      try {
        const { classifyTestFile, parseTestDelta, formatAdvisory } = require(resolve(root, 'scripts/test-delta.cjs'));
        const range = `${plan.mergeBase} to working tree`;
        const trackedDiff = git(root, ['diff', '-U0', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', plan.mergeBase, '--']);
        const addedFiles = git(root, ['diff', '--name-only', '-z', '--diff-filter=A', '--no-renames', plan.mergeBase, '--']).split('\0').filter(Boolean);
        const untrackedTests = git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
          .split('\0').filter(path => classifyTestFile(path) && lstatSync(resolve(root, path), { throwIfNoEntry: false })?.isFile());
        const newDiff = untrackedTests.map(path => {
          const content = readFileSync(resolve(root, path), 'utf8');
          if (!content) return '';
          const lines = content.replace(/\r?\n$/, '').split(/\r?\n/);
          return `diff --git a/${path} b/${path}\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}\n`;
        }).join('');
        const delta = parseTestDelta(trackedDiff + newDiff, [...addedFiles, ...untrackedTests]);
        if (delta.triggered) console.log(formatAdvisory(delta, range));
      } catch {
      }
    }
  }
  const lintCommands = [...new Set(plan.decisions.filter((decision) => decision.status === 'RUN' && decision.scope !== 'dependencies').flatMap((decision) => decision.commands))];
  const verifyManifests = plan.decisions.some(decision => decision.scope === 'dependencies' && decision.status === 'RUN');
  if (values.plan) return 0;
  if (plan.missingScopes.length) return 1;
  if (values.quick && !plan.files.length) {
    console.error('No quick tests selected. Choose a focused --test or review the final plan.');
    return 1;
  }
  if (!plan.jobs.length && !lintCommands.length && !verifyManifests) {
    console.log('No checks executed.');
    return 0;
  }
  if (!/^v24\.24\./.test(process.version)) throw new Error('Use the Node 24.24.x toolchain declared in package.json');
  const outputRoot = resolve(root, '.cache/focused-checks');
  mkdirSync(outputRoot, { recursive: true, mode: 0o700 });
  const output = mkdtempSync(resolve(outputRoot, 'run-'));
  console.log(`Private command logs: ${output}`);
  let pnpm;
  if (verifyManifests) {
    pnpm = pnpmPath();
    const code = await runCommand(process.execPath, [pnpm, 'install', '--frozen-lockfile', '--lockfile-only'], { cwd: root, timeout, log: resolve(output, 'manifest-lockfile.log') });
    if (code) {
      console.error(`Manifest/lockfile preflight failed (${code}). Resolve the mismatch without rewriting tracked files, then rerun.`);
      return code;
    }
  }
  if (plan.jobs.some(job => job.kind !== 'node')) {
    if (!pnpm) pnpm = pnpmPath();
    const code = await runCommand(process.execPath, [pnpm, '--config.verifyDepsBeforeRun=error', 'exec', 'node', '-e', ''], { cwd: root, timeout, env: { ...process.env, pnpm_config_verify_deps_before_run: 'error' }, log: resolve(output, 'dependencies.log') });
    if (code) {
      console.error(`Dependency preflight failed (${code}). Diagnose first; install explicitly with pnpm install --frozen-lockfile only if required.`);
      return code;
    }
  }
  async function runLint() {
    if (!pnpm) pnpm = pnpmPath();
    for (const command of lintCommands) {
      const started = performance.now();
      const parts = command.trim().split(/\s+/);
      const code = await runCommand(process.execPath, [pnpm, ...parts.slice(1)], { cwd: root, timeout, env: { ...process.env, ...(values.smart && { GYMTRACK_HYGIENE_CACHE: '1' }), GYMTRACK_DIFF_BASE: values.base }, log: resolve(output, 'with-lint.log') });
      console.log(`${command}: exit ${code}, ${Math.round(performance.now() - started)} ms`);
      if (code) return code;
    }
  }
  async function runJob(job) {
    const started = performance.now();
    const command = job.program === 'pnpm' ? process.execPath : job.program === 'bash' ? (process.platform === 'win32' ? bashPath() : '/bin/bash') : process.execPath;
    const resultPath = resolve(output, `${plan.jobs.indexOf(job)}.json`);
    const reported = job.program === 'pnpm' || job.kind === 'database';
    const reporterArgs = reported ? ['--reporter=default', '--reporter=json', `--outputFile.json=${resultPath}`] : [];
    const args = [...(job.program === 'pnpm' ? [pnpm] : []), ...job.args, ...reporterArgs];
    let code = await runCommand(command, args, { cwd: resolve(root, job.cwd), timeout, selectedFiles: job.files.map(file => resolve(root, file)), log: resolve(output, `${plan.jobs.indexOf(job)}.log`) });
    if (code === 0 && reported) {
      try { assertVitestSelection(JSON.parse(readFileSync(resultPath, 'utf8')), job.files, root); }
      catch (error) { console.error(error.message); code = 1; }
    }
    console.log(`${job.files.join(', ')}: exit ${code}, ${Math.round(performance.now() - started)} ms`);
    if (code) return code;
  }
  const early = values.smart ? plan.jobs.filter(job => !['database', 'playwright'].includes(job.kind) && !job.files.includes(serverBoundaryTest)) : [];
  for (const job of early) {
    const code = await runJob(job);
    if (code) return code;
  }
  if (lintCommands.length) {
    const code = await runLint();
    if (code) return code;
  }
  for (const job of plan.jobs) {
    if (early.includes(job)) continue;
    const code = await runJob(job);
    if (code) return code;
  }
  console.log(values.quick ? 'Quick checks passed. Final verification and boundary checks remain outstanding.' : 'Selected commands passed. Full CI and any separately required acceptance remain outstanding.');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
