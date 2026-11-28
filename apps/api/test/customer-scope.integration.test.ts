import { and, eq, sql } from 'drizzle-orm';
import { customers, memberships, membershipPlans } from '../src/database/schema/index.js';
import {
  assertCustomerPermission,
  customerPredicate,
  withCustomerRead,
  withCustomerWrite,
} from '../src/customer-domain/scope/customer-scope.js';
import { CustomerDomainError } from '../src/customer-domain/errors/customer-domain.error.js';
import { DatabaseService } from '../src/database/database.service.js';
import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const {
  atlas, rif, suspendedOrg, provisioningOrg, atlasOne, atlasTwo, rifOnly, suspendedSite,
  dualUser, atlasOwner, atlasManager, zeroSiteManager, platformOnly, revokedManager,
  suspendedOwner, provisioningOwner,
} = customerFixture;
let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;

const readCustomers = (tx: Parameters<Parameters<DatabaseService['withIdentity']>[1]>[0]) =>
  tx.select().from(customers);
const readPlans = (tx: Parameters<Parameters<DatabaseService['withIdentity']>[1]>[0]) =>
  tx.select().from(membershipPlans);
const readMemberships = (tx: Parameters<Parameters<DatabaseService['withIdentity']>[1]>[0]) =>
  tx.select().from(memberships);

/**
 * Real-database proof that the restricted grants alone block the ungranted
 * columns. Written as raw SQL because Drizzle cannot emit a column-limited
 * INSERT: its typed `.values()` helper always names every column in the table.
 */
it('cannot write an ungranted generated column even with granted ones present', async () => {
  const failure = await database
    .withIdentityWrite(atlasOwner, (tx) =>
      tx.execute(sql`
        INSERT INTO app.customers
          (id, organization_id, site_id, first_name, last_name, phone, email, status)
        VALUES (${id(999)}, ${atlas}, ${atlasOne}, ${'Gen'}, ${'Id'}, ${null}, ${null}, ${'active'})
      `),
    )
    .catch((error: unknown) => error);
  expectDatabaseCode(failure, '42501');
  const rows = await admin`SELECT count(*)::int AS count FROM app.customers WHERE first_name = 'Gen'`;
  expect(rows[0]?.count).toBe(0);
});

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  database = harness.database;
}, 180000);

afterAll(async () => {
  if (harness) await harness.close();
});

it('connects as the real restricted runtime role, not a privileged one', async () => {
  const roles = await database.db.execute(sql`SELECT current_user, session_user`);
  expect(roles[0]).toMatchObject({
    current_user: 'gymtrack_runtime',
    session_user: 'gymtrack_runtime',
  });
  const [role] = await admin`SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname='gymtrack_runtime'`;
  expect(role).toMatchObject({ rolsuper: false, rolbypassrls: false, rolcreaterole: false });
  const owners = await admin`SELECT count(*)::int AS count FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='app' AND c.relname IN ('customers','membership_plans','memberships')
      AND pg_has_role('gymtrack_runtime', c.relowner, 'MEMBER')`;
  expect(owners[0]?.count).toBe(0);
});

describe('dual organization identity', () => {
  it('builds a CustomerScope for the selected organization only', async () => {
    const seen: string[] = [];
    for (const [user, selected, expectedOrg] of [
      [dualUser, atlas, atlas],
      [dualUser, rif, rif],
    ] as const) {
      await withCustomerRead(
        database,
        { id: user },
        { organizationHeader: selected, resource: 'members' },
        async (_tx, scope) => {
          seen.push(scope.organizationId);
          expect(scope.organizationId).toBe(expectedOrg);
          expect(scope.role).toBe('manager');
          return undefined;
        },
      );
    }
    expect(seen).toEqual([atlas, rif]);
  });

  it('never returns the other organization rows under either selection', async () => {
    const atlasRows = await withCustomerRead(
      database,
      { id: dualUser },
      { organizationHeader: atlas, resource: 'members' },
      async (tx, scope) =>
        readCustomers(tx).where(customerPredicate(scope, customers)),
    );
    // Atlas holds two customers: id(50) at the assigned site and id(54), also
    // inactive. The manager is assigned only atlasOne, so exactly one row.
    expect(atlasRows.map((row) => row.id)).toEqual([id(50)]);
    for (const row of atlasRows) expect(row.organizationId).toBe(atlas);

    const rifRows = await withCustomerRead(
      database,
      { id: dualUser },
      { organizationHeader: rif, resource: 'members' },
      async (tx, scope) => readCustomers(tx).where(customerPredicate(scope, customers)),
    );
    expect(rifRows.map((row) => row.id)).toEqual([id(52)]);
    for (const row of rifRows) expect(row.organizationId).toBe(rif);

    // This is why the explicit predicate is load-bearing rather than a duplicate
    // of RLS. RLS reasons about the authenticated user, not about the selected
    // organization, so a dual-organization identity legitimately passes RLS
    // for Rif rows. Only customerPredicate narrows to the selected scope.
    const rifVisibleUnderAtlas = await withCustomerRead(
      database,
      { id: dualUser },
      { organizationHeader: atlas, resource: 'members' },
      async (tx) => tx.execute(sql`SELECT id FROM app.customers WHERE organization_id = ${rif}`),
    );
    expect(rifVisibleUnderAtlas.length).toBeGreaterThan(0);

    const narrowedByPredicate = await withCustomerRead(
      database,
      { id: dualUser },
      { organizationHeader: atlas, resource: 'members' },
      async (tx, scope) =>
        tx.execute(
          sql`SELECT id FROM app.customers
              WHERE organization_id = ${rif}
                AND ${customerPredicate(scope, customers)}`,
        ),
    );
    expect(narrowedByPredicate).toHaveLength(0);
  });
});

describe('platform admin only identity', () => {
  it('grants no customer-domain access even with the capability present', async () => {
    const [capability] = await admin`SELECT count(*)::int AS count
      FROM private.platform_admins WHERE auth_user_id = ${platformOnly} AND revoked_at IS NULL`;
    expect(capability?.count).toBe(1);

    const work = vi.fn();
    for (const resource of ['members', 'membership-plans', 'memberships'] as const) {
      await expect(
        withCustomerRead(
          database,
          { id: platformOnly },
          { organizationHeader: atlas, resource },
          work,
        ),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        withCustomerWrite(
          database,
          { id: platformOnly },
          { organizationHeader: atlas, resource },
          work,
        ),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(work).not.toHaveBeenCalled();
  });

  it('sees zero customer rows through a direct runtime query', async () => {
    await database.withIdentity(platformOnly, async (tx) => {
      expect(await readCustomers(tx)).toHaveLength(0);
      expect(await readPlans(tx)).toHaveLength(0);
      expect(await readMemberships(tx)).toHaveLength(0);
    });
  });
});

describe('manager site scope', () => {
  it('permits the assigned site and denies the unassigned site', async () => {
    const rows = await withCustomerRead(
      database,
      { id: atlasManager },
      { organizationHeader: atlas, resource: 'members' },
      async (tx, scope) => readCustomers(tx).where(customerPredicate(scope, customers)),
    );
    expect(rows.map((row) => row.siteId)).toEqual([atlasOne]);
    expect(rows.map((row) => row.id)).toEqual([id(50)]);

    await expect(
      withCustomerRead(
        database,
        { id: atlasManager },
        { organizationHeader: atlas, resource: 'members', siteId: atlasTwo },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('sees nothing at all with zero assigned sites', async () => {
    const memberRows = await withCustomerRead(
      database,
      { id: zeroSiteManager },
      { organizationHeader: atlas, resource: 'members' },
      async (tx, scope) => readCustomers(tx).where(customerPredicate(scope, customers)),
    );
    expect(memberRows).toHaveLength(0);
    const membershipRows = await withCustomerRead(
      database,
      { id: zeroSiteManager },
      { organizationHeader: atlas, resource: 'memberships' },
      async (tx, scope) =>
        readMemberships(tx).where(customerPredicate(scope, memberships)),
    );
    expect(membershipRows).toHaveLength(0);
  });

  it('reads organization plans but cannot mutate them', async () => {
    const plans = await withCustomerRead(
      database,
      { id: atlasManager },
      { organizationHeader: atlas, resource: 'membership-plans' },
      async (tx, scope) => readPlans(tx).where(customerPredicate(scope, membershipPlans)),
    );
    expect(plans.map((row) => row.id)).toEqual([id(60)]);

    await expect(
      withCustomerWrite(
        database,
        { id: atlasManager },
        { organizationHeader: atlas, resource: 'membership-plans' },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ status: 403 });

    // The denial is real at the database too, not only in application logic.
    // The failure must be asserted outside the transaction: once PostgreSQL
    // rejects a statement the transaction is aborted, so catching in place and
    // continuing would fail on the next statement instead.
    await expect(
      database.withIdentityWrite(atlasManager, (tx) =>
        tx.execute(sql`
          INSERT INTO app.membership_plans
            (organization_id, name, description, duration_months, price, currency, is_active)
          VALUES (${atlas}, ${'Denied'}, ${null}, ${1}, ${'250.00'}, ${'MAD'}, ${true})
        `),
      ),
    ).rejects.toSatisfy((error: unknown) => {
      expectDatabaseCode(error, '42501');
      return true;
    });
    expect(
      await admin`SELECT count(*)::int AS count FROM app.membership_plans WHERE name = 'Denied'`,
    ).toEqual([{ count: 0 }]);
  });

  it('allows an owner to write a plan in their own organization', async () => {
    // The canonical SQL grants INSERT on named columns only, and PostgreSQL
    // rejects a statement that also names an ungranted column. Drizzle's typed
    // `.values()` helper always emits the full column list including the
    // generated id/created_at/updated_at, so the future services must issue an
    // explicit parameterized column list. That is exactly why this foundation
    // ships restricted write contracts instead of inferred insert models.
    const inserted = await withCustomerWrite(
      database,
      { id: atlasOwner },
      { organizationHeader: atlas, resource: 'membership-plans' },
      async (tx) =>
        tx.execute(sql`
          INSERT INTO app.membership_plans
            (organization_id, name, description, duration_months, price, currency, is_active)
          VALUES (
            ${atlas}, ${'Atlas Annual'}, ${null}, ${12}, ${'2200.00'}, ${'MAD'}, ${true}
          )
          RETURNING id
        `),
    );
    expect(inserted).toHaveLength(1);
    const rows = await admin`SELECT organization_id FROM app.membership_plans
      WHERE id = ${inserted[0]!.id as string}`;
    expect(rows[0]?.organization_id).toBe(atlas);
  });

  it('cannot write through a full-column insert, proving the grant is real', async () => {
    await expect(
      database.withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`
          INSERT INTO app.membership_plans
            (id, organization_id, name, description, duration_months, price,
             currency, is_active, created_at, updated_at)
          VALUES (default, ${atlas}, ${'Blocked'}, ${null}, ${1}, ${'250.00'},
                  ${'MAD'}, ${true}, default, default)
        `),
      ),
    ).rejects.toSatisfy((error: unknown) => {
      expectDatabaseCode(error, '42501');
      return true;
    });
  });
});

describe('suspended and provisioning organizations', () => {
  it('keeps reads available under existing RLS', async () => {
    const rows = await withCustomerRead(
      database,
      { id: suspendedOwner },
      { organizationHeader: suspendedOrg, resource: 'members' },
      async (tx, scope) => readCustomers(tx).where(customerPredicate(scope, customers)),
    );
    expect(rows.map((row) => row.id)).toEqual([id(53)]);
  });

  it.each([suspendedOrg, provisioningOrg])(
    'denies writes for organization %s',
    async (organizationId) => {
      const userId = organizationId === suspendedOrg ? suspendedOwner : provisioningOwner;
      const resource = 'members' as const;
      await expect(
        withCustomerWrite(
          database,
          { id: userId },
          { organizationHeader: organizationId, resource },
          async () => undefined,
        ),
      ).rejects.toMatchObject({ status: 409 });
    },
  );

  it('blocks the write in the database as well, without a partial row', async () => {
    await expect(
      database.withIdentityWrite(suspendedOwner, (tx) =>
        tx.execute(sql`
          INSERT INTO app.customers
            (organization_id, site_id, first_name, last_name, phone, email, status)
          VALUES (${suspendedOrg}, ${suspendedSite}, ${'Nope'}, ${'Nope'}, ${null}, ${null}, ${'active'})
        `),
      ),
    ).rejects.toSatisfy((error: unknown) => {
      expectDatabaseCode(error, '42501');
      return true;
    });
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE organization_id = ${suspendedOrg} AND first_name = 'Nope'`;
    expect(rows[0]?.count).toBe(0);
  });
});

describe('revocation takes effect on the next request', () => {
  it('denies a staff membership revoked before any request', async () => {
    const [membership] = await admin`SELECT revoked_at FROM app.staff_memberships
      WHERE auth_user_id = ${revokedManager} AND revoked_at IS NOT NULL`;
    expect(membership?.revoked_at).not.toBeNull();
    await expect(
      withCustomerRead(
        database,
        { id: revokedManager },
        { organizationHeader: atlas, resource: 'members' },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ status: 403 });
    await database.withIdentity(revokedManager, async (tx) => {
      expect(await readCustomers(tx)).toHaveLength(0);
    });
  });

  it('drops a site assignment on the next request after it is revoked', async () => {
    const read = () =>
      withCustomerRead(
        database,
        { id: atlasManager },
        { organizationHeader: atlas, resource: 'members' },
        async (tx, scope) => readCustomers(tx).where(customerPredicate(scope, customers)),
      );
    expect((await read()).map((row) => row.id)).toEqual([id(50)]);
    await admin`UPDATE app.site_assignments SET revoked_at = now() WHERE id = ${id(42)}`;
    expect(await read()).toHaveLength(0);
    // Also invisible directly, proving RLS and application scoping agree.
    await database.withIdentity(atlasManager, async (tx) => {
      expect(await readCustomers(tx)).toHaveLength(0);
    });
  });

  it('revokes staff access on the next request after revocation', async () => {
    const read = () =>
      withCustomerRead(
        database,
        { id: atlasManager },
        { organizationHeader: atlas, resource: 'members' },
        async (tx) => readCustomers(tx),
      );
    await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${id(33)}`;
    await expect(read()).rejects.toMatchObject({ status: 403 });
  });
});

describe('composed customer query predicates', () => {
  it('combines the predicate with a status filter without widening scope', async () => {
    const rows = await withCustomerRead(
      database,
      { id: atlasOwner },
      { organizationHeader: atlas, resource: 'members' },
      async (tx, scope) =>
        readCustomers(tx).where(
          and(
            customerPredicate(scope, customers),
            eq(customers.status, 'inactive'),
          ),
        ),
    );
    // Only the inactive Atlas member matches; the Rif and suspended rows are
    // excluded by the organization predicate even though they share the status.
    expect(rows.map((row) => row.id)).toEqual([id(54)]);
    for (const row of rows) expect(row.organizationId).toBe(atlas);
  });

  it('denies a cross-organization read with a generic forbidden, not not-found detail', async () => {
    const failure = await withCustomerRead(
      database,
      { id: atlasManager },
      { organizationHeader: atlas, resource: 'members', siteId: atlasTwo },
      async () => undefined,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CustomerDomainError);
    expect((failure as CustomerDomainError).getResponse()).toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expect(() => assertCustomerPermission({
      organizationId: atlas,
      role: 'manager',
      siteIds: [atlasOne],
      organizationStatus: 'active',
      permissions: new Set(),
    }, { resource: 'members', siteId: rifOnly }, true)).toThrow(CustomerDomainError);
  });
});