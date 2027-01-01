import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  apiDatabaseViolations,
  changedLines,
  commentViolations,
  cssImportViolations,
  isAllowedComment,
  overflowViolations,
  rawAmountViolations,
  runCheckDiffStandards,
  sqlMigrationGuardViolations,
  webCallGuardViolations,
} from './check-diff-standards.mjs';

test('comment guard flags explanatory comments on changed lines and ignores strings/templates', () => {
  const source = [
    'const url = "https://example.com//not-a-comment";',
    'const templ = `https://example.com/${a}/${b}`;',
    'const multi = `line 1',
    'line 2`;',
    'const value = 1; // explain',
  ].join('\n');
  assert.deepEqual(commentViolations(source, new Set([1, 2, 3, 4])), []);
  assert.deepEqual(commentViolations(source, new Set([5]), 'a.ts'), ['a.ts:5: explanatory comment']);
});

test('comment guard allows directives and shebangs', () => {
  assert.equal(isAllowedComment('// eslint-disable-next-line'), true);
  assert.equal(isAllowedComment('#!/usr/bin/env node'), true);
  const source = '#!/usr/bin/env node\n// eslint-disable-next-line\nconst value = 1;\n';
  assert.deepEqual(commentViolations(source, new Set([2])), []);
});

test('comment guard flags TODO comments', () => {
  const source = '// TODO: fix later\nconst value = 1;\n';
  assert.deepEqual(commentViolations(source, new Set([1]), 'b.ts'), ['b.ts:1: TODO/FIXME comment']);
});

test('css import guard rejects @ui-sdk imports', () => {
  const violations = cssImportViolations('@import "@ui-sdk/styles";\n', 'globals.css');
  assert.equal(violations.length, 1);
});

test('overflow guard rejects missing relative when sr-only is a descendant', () => {
  const source = 'export function T() { return <div className="overflow-x-auto"><span className="sr-only">x</span></div>; }';
  assert.equal(overflowViolations(source, 'test.tsx').length, 1);
});

test('overflow guard allows relative on the scroll container or an enclosing parent', () => {
  const direct = 'export function T() { return <div className="relative overflow-x-auto"><span className="sr-only">x</span></div>; }';
  const wrapped = 'export function T() { return <div className="relative overflow-hidden"><div className="overflow-x-auto"><span className="sr-only">x</span></div></div>; }';
  assert.equal(overflowViolations(direct, 'test.tsx').length, 0);
  assert.equal(overflowViolations(wrapped, 'test.tsx').length, 0);
});


test('comment guard detects comments inside empty blocks via getChildren', () => {
  const source = 'function f() { // TODO }';
  assert.deepEqual(commentViolations(source, new Set([1]), 'c.ts'), ['c.ts:1: TODO/FIXME comment']);
});

test('overflow guard does not treat hover:relative or sm:relative as containment', () => {
  const source = 'export function T() { return <div className="hover:relative overflow-x-auto"><span className="sr-only">x</span></div>; }';
  assert.equal(overflowViolations(source, 'test.tsx').length, 1);
  const source2 = 'export function T() { return <div className="sm:relative overflow-x-auto"><span className="sr-only">x</span></div>; }';
  assert.equal(overflowViolations(source2, 'test.tsx').length, 1);
});

test('amount guard rejects a raw price in text, labels and joined strings', () => {
  for (const body of [
    '<p>{plan.price} {plan.currency}</p>',
    '<option>{item.name} · {item.price} MAD</option>',
    '<p>{total}&nbsp;MAD</p>',
    '<strong>{free ? "0.00 MAD (Free plan)" : `${plan?.price} MAD`}</strong>',
    '<p>{ready && plan.price}</p>',
    '<p>{total + " MAD"}</p>',
    '<p>{bucket.netAmountMinor}</p>',
    '<p>Total 300.00 MAD</p>',
    '<tr aria-label={`${row.amountMinor} · paid`} />',
  ]) {
    assert.notDeepEqual(rawAmountViolations(`const Screen = () => ${body};`), [], body);
  }
  assert.deepEqual(rawAmountViolations('const Screen = () => (\n  <p>{plan.price}</p>\n);'), [
    'apps/web/src/app/dashboard/input.tsx:2: raw amount on screen; use formatPrice or formatMad',
  ]);
});

test('amount guard allows formatted amounts, form values and screens outside the workspace', () => {
  for (const body of [
    '<p>{formatPrice(plan.price, plan.currency)} · {plan.name}</p>',
    '<tr aria-label={`${formatMad(item.amountMinor)} · ${received}`} />',
    '<input name="price" value={price} />',
    '<Dialog amountMinor={item.amountMinor} currency="MAD" />',
    '<p>{plan.price === "0.00" ? "Free" : formatPrice(plan.price)}</p>',
    '<p>All prices are in Moroccan dirhams (MAD).</p>',
  ]) {
    assert.deepEqual(rawAmountViolations(`const Screen = () => ${body};`), [], body);
  }
  assert.deepEqual(rawAmountViolations('const Screen = () => <p>{plan.price}</p>;', 'apps/web/src/app/page.tsx'), []);
});

test('css import guard strips comments and matches url variants', () => {
  const source = '/* @import "@ui-sdk/styles"; */\n@import url("@ui-sdk/styles");\n@import url(\'@ui-sdk/styles\');\n@import url(@ui-sdk/styles);\n';
  const violations = cssImportViolations(source, 'globals.css');
  assert.equal(violations.length, 3);
});

function gitFixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'gymtrack-standards-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const put = (path, source) => {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  };
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  };
  git('init', '-q');
  return { cwd, git, put, commit };
}

test('missing merge base makes the standards CLI fail closed', () => {
  const cli = fileURLToPath(new URL('./check-diff-standards.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--base', 'refs/heads/missing-standards-fixture'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cannot resolve Git merge base against refs\/heads\/missing-standards-fixture/);
});

test('non-ASCII and C-quoted paths retain final working-tree changed lines', t => {
  const f = gitFixture(t);
  const files = ['apps/api/src/mémber.ts', ...(process.platform === 'win32' ? [] : ['apps/api/src/quoted"member.ts'])];
  for (const file of files) f.put(file, 'const value = 1;\n');
  f.commit();
  f.git('config', 'core.quotepath', 'true');
  for (const file of files) f.put(file, 'const value = 1; // explanatory\n');
  const lines = changedLines(f.cwd, 'HEAD');
  for (const file of files) assert.deepEqual([...lines.get(file)], [1]);
  assert.equal(runCheckDiffStandards(['--base', 'HEAD'], f.cwd, {}), 1);
});

test('API-only diffs skip the web guards locally, while web changes, full mode and CI scan all TSX', t => {
  const f = gitFixture(t);
  f.put('apps/web/src/existing.tsx', '<div className="overflow-x-auto"><span className="sr-only" /></div>');
  f.put('apps/api/src/service.ts', 'const value = 1;');
  f.commit();
  f.put('apps/api/src/service.ts', 'const value = 2;');
  const base = ['--base', 'HEAD'];
  assert.equal(runCheckDiffStandards(base, f.cwd, {}), 0);
  assert.equal(runCheckDiffStandards([...base, '--full'], f.cwd, {}), 1);
  assert.equal(runCheckDiffStandards(base, f.cwd, { CI: 'true' }), 1);
  f.put('apps/web/package.json', '{}');
  assert.equal(runCheckDiffStandards(base, f.cwd, {}), 1);
});

test('a readable base with a corrupt Git index fails to read the diff', t => {
  const f = gitFixture(t);
  f.put('source.ts', 'const value = 1;');
  f.commit();
  f.put('.git/index', 'invalid index');
  assert.throws(() => changedLines(f.cwd, 'HEAD'), /Cannot read Git diff against HEAD/);
});

test('suppressed text diffs in .gitattributes fail closed for source files', t => {
  const f = gitFixture(t);
  f.put('.gitattributes', '*.ts -diff\n');
  const files = ['source.ts', ...(process.platform === 'win32' ? [] : ['line\nbreak.ts'])];
  for (const file of files) f.put(file, 'const value = 1;\n');
  f.commit();
  for (const file of files) {
    f.put(file, 'const value = 1; // explanatory\n');
    assert.throws(() => changedLines(f.cwd, 'HEAD'), /Git suppressed text diff/);
    f.put(file, 'const value = 1;\n');
  }
});

test('GYMTRACK_DIFF_BASE overrides the default base when --base is omitted', t => {
  const f = gitFixture(t);
  f.put('source.ts', 'const value = 1;\n');
  f.commit();
  f.put('source.ts', 'const value = 1; // explanatory\n');
  assert.equal(runCheckDiffStandards([], f.cwd, { GYMTRACK_DIFF_BASE: 'HEAD' }), 1);
  f.put('source.ts', 'const value = 2;\n');
  assert.equal(runCheckDiffStandards([], f.cwd, { GYMTRACK_DIFF_BASE: 'HEAD' }), 0);
});

test('API database guard blocks .prepare(), prepare: true, and direct database.db calls outside helpers', () => {
  const bad = [
    'const q = query.prepare("q");',
    'const opts = { prepare: true };',
    'await this.database.db.select().from(t);',
    'const handle = this.database.db;',
  ].join('\n');
  const violations = apiDatabaseViolations(bad, new Set([1, 2, 3, 4]), 'apps/api/src/members/members.service.ts');
  assert.equal(violations.length, 4);
  assert.match(violations[0], /\.prepare\(\)/);
  assert.match(violations[1], /prepare: true/);
  assert.match(violations[2], /direct database\.db/);
  assert.match(violations[3], /direct database\.db/);
  assert.deepEqual(
    apiDatabaseViolations('await this.database.db.transaction(fn);\n', new Set([1]), 'apps/api/src/database/database.service.ts'),
    [],
  );
  assert.deepEqual(
    apiDatabaseViolations('await this.database.db.transaction(fn);\n', new Set([1]), 'apps/api/src/owner-invitations/service.ts'),
    [],
  );
  assert.deepEqual(
    apiDatabaseViolations('const opts = { prepare: false };\nconst label = "prepare: true";\n', new Set([1, 2]), 'apps/api/src/members/members.service.ts'),
    [],
  );
  const multilineApi = [
    'const handle = this.database',
    '  .db;',
    'const prepared = query',
    '  .prepare("q");',
  ].join('\n');
  const multilineViolations = apiDatabaseViolations(multilineApi, new Set([2, 4]), 'apps/api/src/members/members.service.ts');
  assert.equal(multilineViolations.length, 2);
  assert.match(multilineViolations[0], /:2: forbidden direct database\.db/);
  assert.match(multilineViolations[1], /:4: forbidden \.prepare\(\)/);
});

test('web call guard blocks layout revalidation, cross-request caching, and dashboard setInterval polling', () => {
  const bad = [
    '"use cache";',
    'import { unstable_cache } from "next/cache";',
    'revalidatePath("/", "layout");',
    'const timer = window.setInterval(poll, 5000);',
  ].join('\n');
  const violations = webCallGuardViolations(bad, new Set([1, 2, 3, 4]), 'apps/web/src/app/dashboard/page.tsx');
  assert.equal(violations.length, 4);
  assert.deepEqual(
    webCallGuardViolations('revalidatePath("/dashboard/members");\n', new Set([1]), 'apps/web/src/app/dashboard/members/actions.ts'),
    [],
  );
  assert.deepEqual(
    webCallGuardViolations('window.setInterval(sync, 1000);\n', new Set([1]), 'apps/web/src/lib/auth/session-revision.ts'),
    [],
  );
  const multilineWeb = [
    'revalidatePath(',
    '  "/",',
    '  "layout",',
    ');',
  ].join('\n');
  const multilineWebViolations = webCallGuardViolations(multilineWeb, new Set([3]), 'apps/web/src/app/dashboard/actions.ts');
  assert.equal(multilineWebViolations.length, 1);
  assert.match(multilineWebViolations[0], /revalidatePath/);
});

test('SQL migration guard rejects raw current_setting(), correlated SELECT wrappers, and unsafe private helpers in FOR SELECT policies', () => {
  const badSql = [
    'CREATE POLICY bad_raw ON app.customers FOR SELECT TO gymtrack_runtime',
    "USING (EXISTS (SELECT 1 FROM app.staff_memberships m WHERE m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid));",
    'CREATE POLICY bad_correlated_wrapper ON app.customers FOR SELECT TO gymtrack_runtime',
    "USING ((SELECT EXISTS (SELECT 1 FROM app.staff_memberships m WHERE m.auth_user_id = current_setting('gymtrack.auth_user_id', true)::uuid)));",
    'CREATE POLICY bad_select_from ON app.customers FOR SELECT TO gymtrack_runtime',
    "USING (organization_id IN (SELECT current_setting('gymtrack.auth_user_id', true)::uuid FROM app.staff_memberships));",
    'CREATE POLICY bad_definer ON app.payments FOR SELECT TO gymtrack_runtime',
    'USING (private.can_read_payment(organization_id, id));',
    'CREATE POLICY bad_bare_const_helper ON app.payments FOR SELECT TO gymtrack_runtime',
    "USING (private.has_role('admin'));",
  ].join('\n');
  const violations = sqlMigrationGuardViolations(badSql, 'supabase/migrations/20261220000000_bad.sql');
  assert.equal(violations.length, 5);
  assert.match(violations[0], /InitPlan/);
  assert.match(violations[1], /InitPlan/);
  assert.match(violations[2], /InitPlan/);
  assert.match(violations[3], /row-parameterized private\.\* helper/);
  assert.match(violations[4], /parameterized private\.\* helper.*InitPlan/);
});

test('SQL migration guard accepts scalar InitPlan subqueries, constant InitPlan helpers, and zero-arg gate checks', () => {
  const goodSql = [
    'CREATE POLICY good_initplan ON app.announcements FOR SELECT TO gymtrack_runtime',
    'USING ((SELECT private.credential_gate_allows_business_access()) AND EXISTS (SELECT 1 FROM app.staff_memberships m WHERE m.auth_user_id = (NULLIF((SELECT current_setting(\'gymtrack.auth_user_id\', true)), \'\'))::uuid));',
    'CREATE POLICY good_const_initplan ON app.announcements FOR SELECT TO gymtrack_runtime',
    "USING ((SELECT private.has_role('admin'::text)));",
    'CREATE POLICY good_realtime ON realtime.messages FOR SELECT TO authenticated',
    "USING (auth_user_id = (SELECT COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), ''), (NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid));",
    'CREATE POLICY good_insert ON app.payments FOR INSERT TO gymtrack_runtime',
    'WITH CHECK (private.can_insert_payment(organization_id, membership_period_id));',
  ].join('\n');
  assert.deepEqual(sqlMigrationGuardViolations(goodSql, 'supabase/migrations/20261220000001_good.sql'), []);
});

test('constant array InitPlans are accepted while row-dependent arrays remain forbidden', () => {
  const constant = "CREATE POLICY p ON app.customers FOR SELECT USING (site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['members.read']::text[]))::uuid[]));";
  assert.deepEqual(sqlMigrationGuardViolations(constant), []);
  assert.match(sqlMigrationGuardViolations(constant.replace("'members.read'", "site_id::text"))[0], /row-parameterized/);
  assert.match(sqlMigrationGuardViolations(constant.replace("(SELECT private.actor_permission_site_ids(ARRAY['members.read']::text[]))", "private.actor_permission_site_ids(ARRAY['members.read']::text[])"))[0], /InitPlan/);
});

test('standards CLI runs API, web, and SQL migration guards on changed files', t => {
  const f = gitFixture(t);
  f.put('apps/api/src/members/s.ts', 'export const x = 1;\n');
  f.put('apps/web/src/app/dashboard/view.tsx', 'export function View() { return <div />; }\n');
  f.commit();
  f.put('apps/api/src/members/s.ts', 'export const x = { prepare: true };\n');
  assert.equal(runCheckDiffStandards(['--base', 'HEAD'], f.cwd, {}), 1);
  f.put('apps/api/src/members/s.ts', 'export const x = 1;\n');
  f.put('apps/web/src/app/dashboard/view.tsx', 'export function View() { setInterval(() => {}, 1000); return <div />; }\n');
  assert.equal(runCheckDiffStandards(['--base', 'HEAD'], f.cwd, {}), 1);
  f.put('apps/web/src/app/dashboard/view.tsx', 'export function View() { return <div />; }\n');
  f.put('supabase/migrations/20261220120000_bad.sql', "CREATE POLICY p ON app.t FOR SELECT USING (id = current_setting('gymtrack.auth_user_id', true)::uuid);\n");
  assert.equal(runCheckDiffStandards(['--base', 'HEAD'], f.cwd, {}), 1);
});
