import { sessionPlatformFixture } from './session-platform-fixture.ts';
import inventory from './gym-export.json' with { type: 'json' };
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectCatalog, latestRegisteredCatalog, pg17CreatorFixture, registeredMigrationVersions } from './verify-state.mjs';

const binaries = process.env.GYMTRACK_CUSTOMER_TEST_PG_BIN;
const enabled = Boolean(binaries);
const migration = '20261004120849';
const memberNumberMigration = '20261122230156';
const memberCodeMigration = '20261227230805';
const names = ['customers', 'membership_plans', 'memberships'];
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let sql, runtime, connectRuntime, directory, started = false, port, backfilledMember, backfilledCodes;
const rootUser = process.platform !== 'win32' && process.getuid?.() === 0;
const command = (name, args) => {
  const program = join(binaries, name + (process.platform === 'win32' ? '.exe' : ''));
  return execFileSync(rootUser ? 'runuser' : program, rootUser ? ['-u', 'postgres', '--', program, ...args] : args,
    { stdio: 'ignore', timeout: 60000 });
};

before(async () => {
  if (!enabled) return;
  mkdirSync('.cache', { recursive: true });
  directory = mkdtempSync(resolve('.cache/customer-db-'));
  if (rootUser) execFileSync('chown', ['postgres:postgres', directory]);
  command('initdb', ['-D', join(directory, 'data'), '-U', 'postgres', '-A', 'trust', '--no-locale', '--no-sync', '-E', 'UTF8']);
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  command('pg_ctl', ['-D', join(directory, 'data'), '-l', join(directory, 'server.log'), '-o', `-h 127.0.0.1 -k ${directory} -p ${port} -c fsync=off -c synchronous_commit=off`, '-w', 'start']);
  started = true;
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres').default ?? require('postgres');
  sql = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {} });
  await sql.unsafe(`CREATE EXTENSION pgcrypto; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); ${sessionPlatformFixture}
    CREATE SCHEMA storage;
    CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);`);
  for (const filename of readdirSync('supabase/migrations').filter(name => name.endsWith('.sql')).sort()) {
    const version = filename.slice(0, 14);
    if (version === memberNumberMigration) {
      await sql.unsafe(`
        INSERT INTO app.organizations(id,name,slug,status) VALUES ('${id(990)}','Backfill','backfill', 'active');
        INSERT INTO app.sites(id,organization_id,name) VALUES ('${id(991)}','${id(990)}','Backfill');
        INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name)
          VALUES ('${id(992)}','${id(990)}','${id(991)}','Before','Migration');
      `);
    }
    if (version === memberCodeMigration) {
      await sql.unsafe(`
        INSERT INTO app.organizations(id,name,slug,status) VALUES
          ('${id(980)}','Large','large','active'),('${id(981)}','Medium','medium','active');
        INSERT INTO app.sites(id,organization_id,name) VALUES
          ('${id(982)}','${id(980)}','North'),('${id(983)}','${id(980)}','South'),('${id(984)}','${id(981)}','Only');
        INSERT INTO app.customers(organization_id,site_id,first_name,last_name,created_at)
          SELECT '${id(980)}', CASE WHEN n % 2 = 0 THEN '${id(982)}'::uuid ELSE '${id(983)}'::uuid END, 'Large', n::text,
            timestamptz '2026-01-01' + (n * 7919 % 500) * interval '1 minute' FROM generate_series(1, 1000) AS n;
        INSERT INTO app.customers(organization_id,site_id,first_name,last_name,created_at)
          SELECT '${id(981)}', '${id(984)}', 'Medium', n::text,
            timestamptz '2026-01-01' + (n * 7919 % 100) * interval '1 minute' FROM generate_series(1, 200) AS n;
      `);
    }
    await sql.unsafe(readFileSync(`supabase/migrations/${filename}`, 'utf8'));
    await sql`INSERT INTO supabase_migrations.schema_migrations VALUES (${version})`;
    if (version === memberNumberMigration) {
      [backfilledMember] = await sql`SELECT id,first_name,last_name,member_number::text AS number FROM app.customers WHERE id=${id(992)}`;
      await sql`DELETE FROM app.customers WHERE id=${id(992)}`;
      await sql`DELETE FROM app.organizations WHERE id=${id(990)}`;
    }
    if (version === memberCodeMigration) {
      backfilledCodes = {};
      for (const [name, org, site] of [['large', 980, 982], ['medium', 981, 984]]) {
        const existing = await sql`SELECT member_code FROM app.customers WHERE organization_id=${id(org)} ORDER BY created_at, id`;
        const [next] = await sql`INSERT INTO app.customers(organization_id,site_id,first_name,last_name)
          VALUES (${id(org)},${id(site)},'After','Migration') RETURNING member_code`;
        backfilledCodes[name] = { existing: existing.map(row => row.member_code), next: next.member_code };
      }
      await sql`DELETE FROM app.customers WHERE organization_id IN (${id(980)},${id(981)})`;
      await sql`DELETE FROM app.organizations WHERE id IN (${id(980)},${id(981)})`;
      const [counters] = await sql`SELECT count(*)::int AS count FROM private.member_code_counters`;
      backfilledCodes.remainingCounters = counters.count;
    }
  }
  await sql.unsafe(`INSERT INTO auth.users VALUES ('${id(10)}'),('${id(11)}'),('${id(12)}'),('${id(13)}'),('${id(14)}');
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${id(1)}','Atlas','atlas','active'),('${id(2)}','Rif','rif','active');
    INSERT INTO app.sites(id,organization_id,name) VALUES ('${id(20)}','${id(1)}','One'),('${id(21)}','${id(1)}','Two'),('${id(22)}','${id(2)}','Rif');
    INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role) VALUES
      ('${id(30)}','${id(1)}','${id(10)}','owner'),('${id(31)}','${id(1)}','${id(11)}','manager'),
      ('${id(32)}','${id(2)}','${id(12)}','owner'),('${id(33)}','${id(1)}','${id(14)}','manager');
    INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id) VALUES ('${id(1)}','${id(31)}','${id(20)}');
    INSERT INTO private.platform_admins(auth_user_id) VALUES ('${id(13)}');
    INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name) VALUES
      ('${id(40)}','${id(1)}','${id(20)}','Synthetic','One'),('${id(41)}','${id(1)}','${id(21)}','Synthetic','Two'),('${id(42)}','${id(2)}','${id(22)}','Synthetic','Rif');
    INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
      ('${id(50)}','${id(1)}','Monthly',1,250),('${id(51)}','${id(2)}','Monthly',1,250);
    INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES
      ('${id(60)}','${id(1)}','${id(20)}','${id(40)}','${id(50)}','2026-10-01','2026-11-01'),
      ('${id(61)}','${id(1)}','${id(21)}','${id(41)}','${id(50)}','2026-10-01','2026-11-01'),
      ('${id(62)}','${id(2)}','${id(22)}','${id(42)}','${id(51)}','2026-10-01','2026-11-01');
    ALTER ROLE gymtrack_runtime LOGIN;`);
  await sql.unsafe(`INSERT INTO auth.users VALUES ('${id(15)}'),('${id(16)}');
    INSERT INTO app.organizations(id,name,slug,status) VALUES ('${id(3)}','Codes','codes','active'),('${id(4)}','Other codes','other-codes','active');
    INSERT INTO app.sites(id,organization_id,name) VALUES
      ('${id(23)}','${id(3)}','One'),('${id(24)}','${id(3)}','Two'),('${id(25)}','${id(4)}','Only');
    INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role) VALUES
      ('${id(34)}','${id(3)}','${id(15)}','owner'),('${id(35)}','${id(4)}','${id(16)}','owner');`);
  connectRuntime = () => postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'gymtrack_runtime', max: 1, onnotice: () => {} });
  runtime = connectRuntime();
}, { timeout: 120000 });

after(async () => {
  if (runtime) await runtime.end();
  if (sql) await sql.end();
  if (started) command('pg_ctl', ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
  if (directory && directory.startsWith(resolve('.cache') + (process.platform === 'win32' ? '\\' : '/'))) rmSync(directory, { recursive: true, force: true });
});
const asUser = (user, action, connection = runtime) => connection.begin(async tx => {
  await tx`SELECT set_config('gymtrack.auth_user_id', ${user ? id(user) : ''}, true)`;
  return action(tx);
});
const addMember = async (tx, organization, site) => {
  const [row] = await tx`INSERT INTO app.customers(organization_id,site_id,first_name,last_name)
    VALUES (${id(organization)},${id(site)},'Synthetic','Code') RETURNING id, member_code`;
  return row;
};
const check = (name, fn) => test(name, { skip: !enabled }, fn);

check('existing members receive a number while retaining their record', () => {
  assert.deepEqual({ id: backfilledMember?.id, firstName: backfilledMember?.first_name, lastName: backfilledMember?.last_name },
    { id: id(992), firstName: 'Before', lastName: 'Migration' });
  assert.match(backfilledMember?.number ?? '', /^[1-9][0-9]*$/);
});

check('existing members receive codes from 100 in creation order and the counters continue', () => {
  const codes = count => Array.from({ length: count }, (_, index) => 100 + index);
  assert.deepEqual(backfilledCodes, {
    large: { existing: codes(1000), next: 1100 },
    medium: { existing: codes(200), next: 300 },
    remainingCounters: 0,
  });
});

check('gym export decisions cover the migrated tables even outside the registered catalog', async () => {
  const tables = await sql`
    SELECT n.nspname || '.' || c.relname AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('app', 'private', 'realtime_auth', 'app_private', 'public')
      AND c.relkind IN ('r', 'p') AND NOT c.relispartition
  `;
  const decisions = [...Object.keys(inventory.include), ...Object.keys(inventory.exclude)];
  assert.deepEqual(decisions.sort(), tables.map(row => row.name).sort());
});

check('catalog preserves customer policies and restricts credential-gated access', async () => {
  const snapshot = await sql.begin('read only', tx => inspectCatalog(tx, pg17CreatorFixture));
  const expected = latestRegisteredCatalog();
  for (const key of ['columns', 'constraints', 'indexes']) {
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot.businessCatalog[key].filter(row => names.includes(row.name)))), expected.businessCatalog[key].filter(row => names.includes(row.name)));
  }
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.policies.filter(row => names.includes(row.tablename)))), expected.policies.filter(row => names.includes(row.tablename)));
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.runtimePrivileges.filter(row => names.includes(row.name)))), expected.runtime.grants.filter(row => names.includes(row.name)));
  assert.equal(snapshot.broadBusinessGrants.length, 0);
  assert.equal(snapshot.dangerousBusinessGrants.length, 0);
  assert.equal(snapshot.runtimeRoles[0].rolsuper, false);
  assert.equal(snapshot.runtimeRoles[0].rolbypassrls, false);
  assert.equal(snapshot.runtimeRoles[0].rolcreaterole, false);
  assert.ok(snapshot.history.some(row => row.version === migration), 'the historical customer migration must remain in current history');
  assert.deepEqual(snapshot.history.map(row => row.version), registeredMigrationVersions());
  for (const name of names) {
    assert.deepEqual(snapshot.businessTables.find(row => row.name === name), { name, schema: 'app', owner: 'postgres', rls: true, force_rls: true });
    const policies = snapshot.policies.filter(row => row.tablename === name);
    const credentialGatePolicy = policies.find(row => row.policyname === 'credential_gate_business_access');
    assert.equal(policies.filter(row => row.policyname !== 'credential_gate_business_access').length, 3);
    assert.deepEqual(credentialGatePolicy, {
      tablename: name,
      policyname: 'credential_gate_business_access',
      permissive: 'RESTRICTIVE',
      roles: ['gymtrack_runtime'],
      cmd: 'ALL',
      qual: '( SELECT private.credential_gate_allows_business_access() AS credential_gate_allows_business_access)',
      with_check: '( SELECT private.credential_gate_allows_business_access() AS credential_gate_allows_business_access)',
    });
    const grants = snapshot.runtimePrivileges.find(row => row.name === name);
    assert.equal(grants.delete, false);
    assert.equal(grants.update, false);
    assert.equal(grants.insert, false);
    assert.ok(!grants.updateColumns.includes('organization_id'));
  }
});
check('profile photo objects stay private even beside a permissive object policy', async () => {
  const [policy] = await sql`SELECT permissive, cmd, qual, with_check FROM pg_policies
    WHERE schemaname='storage' AND tablename='objects' AND policyname='gymtrack_profile_photos_server_only'`;
  assert.equal(policy.permissive, 'RESTRICTIVE');
  assert.equal(policy.cmd, 'ALL');
  assert.match(policy.qual, /bucket_id.*gymtrack-profile-photos/);
  assert.match(policy.with_check, /bucket_id.*gymtrack-profile-photos/);
  await sql.unsafe(`GRANT USAGE ON SCHEMA storage TO authenticated;
    GRANT SELECT, INSERT ON storage.objects TO authenticated;
    CREATE POLICY synthetic_other_objects ON storage.objects FOR ALL TO authenticated USING (true) WITH CHECK (true);`);
  await sql`INSERT INTO storage.objects (id, bucket_id) VALUES (${id(996)}, 'gymtrack-profile-photos'), (${id(997)}, 'other')`;
  const visible = await sql.begin(async tx => {
    await tx.unsafe('SET LOCAL ROLE authenticated');
    return tx`SELECT id FROM storage.objects ORDER BY id`;
  });
  assert.deepEqual(visible.map(row => row.id), [id(997)]);
  await assert.rejects(sql.begin(async tx => {
    await tx.unsafe('SET LOCAL ROLE authenticated');
    await tx`INSERT INTO storage.objects (id, bucket_id) VALUES (${id(998)}, 'gymtrack-profile-photos')`;
  }), { code: '42501' });
});
check('owner reads only their tenant; manager reads assigned sites and organization plans', async () => {
  for (const [name, count] of [['customers',2], ['membership_plans',1], ['memberships',2]]) {
    assert.equal((await asUser(10, tx => tx.unsafe(`SELECT id FROM app.${name}`))).length, count);
  }
  assert.equal((await asUser(11, tx => tx`SELECT id FROM app.customers`)).length, 1);
  assert.equal((await asUser(11, tx => tx`SELECT id FROM app.memberships`)).length, 1);
  assert.equal((await asUser(11, tx => tx`SELECT id FROM app.membership_plans`)).length, 1);
  assert.equal((await asUser(14, tx => tx`SELECT id FROM app.customers`)).length, 0);
  for (const user of [null, 13]) for (const name of names) assert.equal((await asUser(user, tx => tx.unsafe(`SELECT id FROM app.${name}`))).length, 0);
});
check('owner writes all three tables; manager writes assigned customers/memberships only', async () => {
  await asUser(10, async tx => {
    await tx`INSERT INTO app.customers(organization_id,site_id,first_name,last_name) VALUES (${id(1)},${id(21)},'Synthetic','Owner')`;
    await tx`UPDATE app.customers SET status='inactive' WHERE id=${id(41)}`;
    await tx`INSERT INTO app.membership_plans(organization_id,name,duration_months,price) VALUES (${id(1)},'Annual',12,2200)`;
    await tx`UPDATE app.membership_plans SET price=260 WHERE id=${id(50)}`;
    await tx`UPDATE app.memberships SET status='suspended' WHERE id=${id(61)}`;
    await tx`INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES (${id(1)},${id(21)},${id(41)},${id(50)},'2026-11-01','2026-12-01')`;
  });
  await asUser(11, async tx => {
    await tx`INSERT INTO app.customers(organization_id,site_id,first_name,last_name) VALUES (${id(1)},${id(20)},'Synthetic','Manager')`;
    assert.equal((await tx`UPDATE app.customers SET status='inactive' WHERE id=${id(40)} RETURNING id`).length, 1);
    await tx`INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES (${id(1)},${id(20)},${id(40)},${id(50)},'2026-11-01','2026-12-01')`;
    assert.equal((await tx`UPDATE app.memberships SET status='cancelled' WHERE id=${id(60)} RETURNING id`).length, 1);
    assert.equal((await tx`UPDATE app.membership_plans SET price=100 WHERE id=${id(50)} RETURNING id`).length, 0);
    assert.equal((await tx`UPDATE app.customers SET status='active' WHERE id=${id(41)} RETURNING id`).length, 0);
    assert.equal((await tx`UPDATE app.memberships SET status='active' WHERE id=${id(62)} RETURNING id`).length, 0);
  });
  await assert.rejects(asUser(11, tx => tx`INSERT INTO app.membership_plans(organization_id,name,duration_months,price) VALUES (${id(1)},'Forbidden',1,100)`));
  for (const orgSite of [[1,21],[2,22]]) await assert.rejects(asUser(11, tx => tx`INSERT INTO app.customers(organization_id,site_id,first_name,last_name) VALUES (${id(orgSite[0])},${id(orgSite[1])},'Synthetic','Denied')`));
  await assert.rejects(asUser(10, tx => tx`INSERT INTO app.customers(organization_id,site_id,first_name,last_name) VALUES (${id(2)},${id(22)},'Synthetic','Other tenant')`));
  assert.equal((await asUser(10, tx => tx`UPDATE app.memberships SET status='cancelled' WHERE id=${id(62)} RETURNING id`)).length, 0);
  for (const user of [null,13]) {
    for (const name of names) assert.equal((await asUser(user, tx => tx.unsafe(`UPDATE app.${name} SET updated_at=now() RETURNING id`))).length, 0);
    await assert.rejects(asUser(user, tx => tx`INSERT INTO app.customers(organization_id,site_id,first_name,last_name) VALUES (${id(1)},${id(20)},'Synthetic','No staff access')`));
  }
  for (const name of names) await assert.rejects(asUser(10, tx => tx.unsafe(`DELETE FROM app.${name}`)));
});
check('composite foreign keys and checks reject mixed tenants/sites and invalid values', async () => {
  for (const [org, site, customer, plan] of [[1,20,40,51],[1,20,41,50],[1,22,42,50]]) {
    await assert.rejects(sql`INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES (${id(org)},${id(site)},${id(customer)},${id(plan)},'2026-10-01','2026-11-01')`, { code: '23503' });
  }
  await assert.rejects(sql`DELETE FROM app.customers WHERE id=${id(40)}`, { code: '23503' });
  await assert.rejects(sql`DELETE FROM app.membership_plans WHERE id=${id(50)}`, { code: '23503' });
  await assert.rejects(sql`UPDATE app.memberships SET end_date='2026-09-01' WHERE id=${id(60)}`, { code: '23514' });
  await assert.rejects(sql`UPDATE app.memberships SET status='unknown' WHERE id=${id(60)}`, { code: '23514' });
  await assert.rejects(sql`UPDATE app.customers SET status='unknown' WHERE id=${id(40)}`, { code: '23514' });
  await assert.rejects(sql`UPDATE app.customers SET first_name=' ' WHERE id=${id(40)}`, { code: '23514' });
  for (const statement of ["duration_months=0", "price=-1", "price='NaN'", "name=' '", "currency='mad'"]) await assert.rejects(sql.unsafe(`UPDATE app.membership_plans SET ${statement} WHERE id='${id(50)}'`), { code: '23514' });
  await assert.rejects(asUser(10, tx => tx`UPDATE app.customers SET organization_id=${id(2)} WHERE id=${id(40)}`), { code: '42501' });
});
check('suspension preserves reads but blocks inserts and updates; revocation removes access', async () => {
  await sql`UPDATE app.organizations SET status='suspended' WHERE id=${id(1)}`;
  try {
    for (const user of [10,11]) {
      for (const name of names) {
        assert.ok((await asUser(user, tx => tx.unsafe(`SELECT id FROM app.${name}`))).length > 0);
        assert.equal((await asUser(user, tx => tx.unsafe(`UPDATE app.${name} SET updated_at=now() RETURNING id`))).length, 0);
      }
      await assert.rejects(asUser(user, tx => tx`INSERT INTO app.customers(organization_id,site_id,first_name,last_name) VALUES (${id(1)},${id(20)},'Synthetic','Suspended')`));
      await assert.rejects(asUser(user, tx => tx`INSERT INTO app.membership_plans(organization_id,name,duration_months,price) VALUES (${id(1)},'Suspended',1,100)`));
      await assert.rejects(asUser(user, tx => tx`INSERT INTO app.memberships(organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES (${id(1)},${id(20)},${id(40)},${id(50)},'2026-11-01','2026-12-01')`));
    }
  } finally { await sql`UPDATE app.organizations SET status='active' WHERE id=${id(1)}`; }
  await sql`UPDATE app.site_assignments SET revoked_at=now() WHERE staff_membership_id=${id(31)}`;
  assert.equal((await asUser(11, tx => tx`SELECT id FROM app.customers`)).length, 0);
  await sql`UPDATE app.staff_memberships SET revoked_at=now() WHERE id=${id(31)}`;
  assert.equal((await asUser(11, tx => tx`SELECT id FROM app.membership_plans`)).length, 0);
});
check('each gym starts at 100 and its sites share one series', async () => {
  const first = await asUser(15, tx => addMember(tx, 3, 23));
  const otherGym = await asUser(16, tx => addMember(tx, 4, 25));
  const otherSite = await asUser(15, tx => addMember(tx, 3, 24));
  assert.deepEqual([first.member_code, otherGym.member_code, otherSite.member_code], [100, 100, 101]);
});
check('two registrations at the same time wait for each other and get different codes', async () => {
  const connections = [connectRuntime(), connectRuntime()];
  let release;
  const released = new Promise(resolve => { release = resolve; });
  let running = [];
  try {
    let announce;
    const inserted = new Promise(resolve => { announce = resolve; });
    const first = asUser(15, async tx => {
      const row = await addMember(tx, 3, 23);
      announce();
      await released;
      return row.member_code;
    }, connections[0]);
    running = [first];
    await Promise.race([inserted, first]);
    const [{ pid }] = await connections[1]`SELECT pg_backend_pid() AS pid`;
    const second = asUser(15, async tx => (await addMember(tx, 3, 24)).member_code, connections[1]);
    running.push(second);
    const deadline = Date.now() + 10000;
    let blockers = 0;
    while (blockers === 0 && Date.now() < deadline) {
      [{ blockers }] = await sql`SELECT cardinality(pg_blocking_pids(${pid}::int)) AS blockers`;
      if (blockers === 0) await delay(20);
    }
    assert.equal(blockers, 1);
    release();
    const [firstCode, secondCode] = await Promise.all(running);
    assert.equal(secondCode, firstCode + 1);
  } finally {
    release();
    await Promise.allSettled(running);
    await Promise.all(connections.map(connection => connection.end()));
  }
});
check('a code is never given twice after a rollback or a deletion', async () => {
  await assert.rejects(asUser(15, async tx => {
    await addMember(tx, 3, 23);
    throw new Error('Synthetic rollback');
  }), /Synthetic rollback/);
  await asUser(15, tx => addMember(tx, 3, 23));
  const highest = await asUser(15, tx => addMember(tx, 3, 23));
  const [codes] = await sql`SELECT count(*)::int AS members, count(DISTINCT member_code)::int AS codes, max(member_code) AS highest
    FROM app.customers WHERE organization_id=${id(3)}`;
  assert.equal(codes.codes, codes.members);
  assert.equal(codes.highest, highest.member_code);
  await sql`DELETE FROM app.customers WHERE id=${highest.id}`;
  assert.equal((await asUser(15, tx => addMember(tx, 3, 23))).member_code, highest.member_code + 1);
});
check('the runtime role cannot choose, change or count a member code', async () => {
  const denied = { code: '42501' };
  await assert.rejects(asUser(15, tx => tx`INSERT INTO app.customers(organization_id,site_id,first_name,last_name,member_code)
    VALUES (${id(3)},${id(23)},'Synthetic','Chosen',5000)`), denied);
  await assert.rejects(asUser(15, tx => tx`UPDATE app.customers SET member_code=5000 WHERE organization_id=${id(3)}`), denied);
  for (const statement of [
    'SELECT * FROM private.member_code_counters',
    `INSERT INTO private.member_code_counters VALUES ('${id(3)}', 100)`,
    'UPDATE private.member_code_counters SET last_code=100',
    'DELETE FROM private.member_code_counters',
    'SELECT private.assign_member_code()',
  ]) await assert.rejects(asUser(15, tx => tx.unsafe(statement)), denied);
  const [submitted] = await sql`INSERT INTO app.customers(organization_id,site_id,first_name,last_name,member_code)
    VALUES (${id(3)},${id(23)},'Synthetic','Submitted',5000) RETURNING member_code`;
  assert.notEqual(submitted.member_code, 5000);
  await assert.rejects(sql`UPDATE app.customers SET member_code=99 WHERE organization_id=${id(4)}`, { code: '23514' });
  await assert.rejects(sql`UPDATE app.customers SET member_code=100 WHERE organization_id=${id(3)}`, { code: '23505' });
});
