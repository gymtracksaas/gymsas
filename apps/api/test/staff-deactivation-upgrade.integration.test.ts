import { readFileSync, readdirSync } from 'node:fs';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
} from './support/customer-postgres-harness.js';

const {
  inspectCatalog,
  normalizeAdminCatalog,
  normalizePolicies,
  pg17CreatorFixture,
} = await import(
  new URL('../../../scripts/db/verify-state.mjs', import.meta.url).href
);

const PREVIOUS_VERSION = '20261016230406';
const STAFF_VERSION = '20261018085222';
const { atlas } = customerFixture;

/**
 * Upgrade-path acceptance for the GYM-85 migration (fresh-path coverage lives in
 * the catalog and staff suites): apply the new forward SQL on top of the already
 * registered migration set, on a disposable cluster, and prove it is additive.
 *
 * The new migration only adds two policies and a column-scoped UPDATE grant, so
 * the assertions are: existing rows are byte-identical, the resulting catalog
 * equals the reviewed snapshot, and the real Deactivate write works against the
 * upgraded database.
 */
describe('owner staff deactivation migration on an existing database', () => {
  // quarantine: #109 existing slow test timeout override
  it('applies on top of the previous migration set without changing existing rows', async () => {
    const harness = await startCustomerPostgres({ throughVersion: PREVIOUS_VERSION });
    try {
      const rowsBefore = await harness.admin`
        SELECT id, organization_id, auth_user_id, role, revoked_at
        FROM app.staff_memberships ORDER BY id`;
      const assignmentsBefore = await harness.admin`
        SELECT id, revoked_at FROM app.site_assignments ORDER BY id`;

      const upgrade = readFileSync(
        new URL(
          '../../../supabase/migrations/20261018085222_owner_staff_deactivation.sql',
          import.meta.url,
        ),
        'utf8',
      );
      await harness.admin.unsafe(upgrade);
      await harness.admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${STAFF_VERSION})`;

      const rowsAfter = await harness.admin`
        SELECT id, organization_id, auth_user_id, role, revoked_at
        FROM app.staff_memberships ORDER BY id`;
      expect(rowsAfter).toEqual(rowsBefore);
      const assignmentsAfter = await harness.admin`
        SELECT id, revoked_at FROM app.site_assignments ORDER BY id`;
      expect(assignmentsAfter).toEqual(assignmentsBefore);

      // The upgraded database equals the reviewed catalog snapshot.
      const state = await harness.admin.begin('read only', (tx) =>
        inspectCatalog(tx, pg17CreatorFixture),
      );
      const expected = JSON.parse(
        readFileSync(
          new URL(
            '../../../scripts/db/catalogs/20261018085222.json',
            import.meta.url,
          ),
          'utf8',
        ),
      );
      expect(state.businessCatalog).toEqual(expected.businessCatalog);
      expect(normalizeAdminCatalog(state.adminCatalog)).toEqual(
        normalizeAdminCatalog(expected.adminCatalog),
      );
      expect(normalizePolicies(state.policies)).toEqual(
        normalizePolicies(expected.policies),
      );
      expect(state.runtimePrivileges).toEqual(expected.runtime.grants);

      // The upgraded database equals the reviewed catalog snapshot above. Bring
      // the cluster to current history before exercising the service, because
      // the request-time scope now also reads the GYM-81 custom_role_id column.
      for (const name of readdirSync(new URL('../../../supabase/migrations/', import.meta.url))
        .filter((entry) => entry.endsWith('.sql') && entry.slice(0, 14) > STAFF_VERSION)
        .sort()) {
        await harness.admin.unsafe(
          readFileSync(
            new URL(`../../../supabase/migrations/${name}`, import.meta.url),
            'utf8',
          ),
        );
        await harness.admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
      }

      // The real Owner-only write path works against the upgraded database.
      const writes = new StaffWriteService(harness.database);
      const first = await writes.deactivate({ id: id(11) }, atlas, id(33));
      expect(first.changed).toBe(true);
      expect(first.staff.status).toBe('deactivated');
      const audits = await harness.admin`
        SELECT count(*)::int AS count FROM private.audit_events
        WHERE resource_id = ${id(33)}`;
      expect(audits[0]?.count).toBe(1);
      const repeat = await writes.deactivate({ id: id(11) }, atlas, id(33));
      expect(repeat.changed).toBe(false);
    } finally {
      await harness.close();
    }
  }, 180000);
});
