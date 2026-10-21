/**
 * TEMPORARY diagnostic — not part of the deliverable.
 *
 * It prints the raw database outcome of the role creation path so the
 * acceptance failure can be read from the CI log. It is removed as soon as
 * the cause is known.
 */
import { eq, sql } from 'drizzle-orm';

import { DatabaseService } from '../src/database/database.service.js';
import { auditEvents } from '../src/database/schema/audit-events.schema.js';
import { staffMemberships } from '../src/database/schema/staff-memberships.schema.js';
import { resolveScope } from '../src/customer-domain/scope/customer-scope.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOwner } = customerFixture;

let harness: CustomerPostgresHarness;
let database: DatabaseService;

const describeError = (error: unknown) => ({
  name: error instanceof Error ? error.name : typeof error,
  message: error instanceof Error ? error.message : String(error),
  code: (error as { code?: unknown } | null)?.code,
  cause:
    (error as { cause?: unknown } | null)?.cause instanceof Error
      ? (error as { cause: Error }).cause.message
      : undefined,
});

const report = async (label: string, work: () => Promise<unknown>) => {
  const outcome = await work()
    .then((value) => ({ ok: true, value: JSON.stringify(value) }))
    .catch((error: unknown) => ({ ok: false, error: describeError(error) }));
  console.log(`DIAG ${label} ${JSON.stringify(outcome)}`);
};

beforeAll(async () => {
  harness = await startCustomerPostgres();
  database = harness.database;
}, 180000);

afterAll(async () => {
  if (harness) await harness.close();
});

describe('diagnostic (temporary)', () => {
  it('prints the raw database outcome of the role creation path', async () => {
    await report('SCOPE', () =>
      database.withIdentity(atlasOwner, (tx) => resolveScope(tx, atlasOwner, atlas)),
    );

    await report('ROLE_INSERT', () =>
      database.withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`INSERT INTO app.staff_roles (organization_id, name, catalog_version)
          VALUES (${atlas}, 'Diag role', 1)
          RETURNING id, name, catalog_version, created_at`),
      ),
    );

    await report('ROLE_INSERT_NO_RETURNING', () =>
      database.withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`INSERT INTO app.staff_roles (organization_id, name, catalog_version)
          VALUES (${atlas}, 'Diag role 2', 1)`),
      ),
    );

    await report('ROLE_ROW_TYPES', () =>
      database.withIdentityWrite(atlasOwner, async (tx) => {
        const rows = (await tx.execute(
          sql`SELECT id, name, catalog_version, created_at FROM app.staff_roles
            WHERE name = 'Diag role 2'`,
        )) as Array<Record<string, unknown>>;
        const row = rows[0];
        return {
          count: rows.length,
          createdAtIsDate: row?.['created_at'] instanceof Date,
          createdAtType: typeof row?.['created_at'],
          catalogVersionType: typeof row?.['catalog_version'],
          keys: row === undefined ? [] : Object.keys(row),
        };
      }),
    );

    await report('PERMISSION_INSERT', () =>
      database.withIdentityWrite(atlasOwner, async (tx) => {
        const [inserted] = (await tx.execute(
          sql`INSERT INTO app.staff_roles (organization_id, name, catalog_version)
            VALUES (${atlas}, 'Diag role 3', 1) RETURNING id`,
        )) as Array<{ id: string }>;
        await tx.execute(sql`INSERT INTO app.staff_role_permissions (staff_role_id, permission_key)
          VALUES (${inserted!.id}, 'members.read')`);
        return { roleId: inserted!.id };
      }),
    );

    await report('AUDIT_INSERT', () =>
      database.withIdentityWrite(atlasOwner, (tx) =>
        tx.insert(auditEvents).values({
          actorAuthUserId: atlasOwner,
          eventType: 'staff_role.created',
          organizationId: atlas,
          resourceType: 'staff_role',
          resourceId: id(999),
          metadata: { name: 'Diag role', catalogVersion: 1, permissions: [] },
        }),
      ),
    );

    await report('STAFF_DIRECTORY_SELECT', () =>
      database.withIdentityWrite(atlasOwner, async (tx) => {
        await tx.execute(
          sql`SELECT set_config('gymtrack.staff_admin_organization_id', ${atlas}, true)`,
        );
        const rows = (await tx
          .select()
          .from(staffMemberships)
          .where(eq(staffMemberships.id, id(33)))) as unknown as Array<
          Record<string, unknown>
        >;
        return rows.map((row) => ({
          id: row['id'],
          role: row['role'],
          revoked: row['revokedAt'],
        }));
      }),
    );

    await report('STAFF_DEACTIVATE_UPDATE', () =>
      database.withIdentityWrite(atlasOwner, async (tx) => {
        await tx.execute(
          sql`SELECT set_config('gymtrack.staff_admin_organization_id', ${atlas}, true)`,
        );
        const rows = (await tx
          .update(staffMemberships)
          .set({ revokedAt: new Date() })
          .where(eq(staffMemberships.id, id(33)))) as unknown as Array<
          Record<string, unknown>
        >;
        return rows.map((row) => ({ id: row['id'], revoked: row['revokedAt'] }));
      }),
    );
  });
});
