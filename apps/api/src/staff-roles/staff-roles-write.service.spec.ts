import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  staffRoleInsert,
  staffRolePermissionArray,
  staffRolePermissionInsert,
} from './staff-roles-write.service.js';

/**
 * The role insert statements are written out by hand so they stay aligned with
 * the runtime column grant. These assertions pin that alignment without a
 * database: the granted columns are exactly the ones in the statement, the
 * generated id and timestamp are never written by the runtime, and every value
 * is a bound parameter.
 */
const dialect = new PgDialect();

describe('staff role insert statements (GYM-82)', () => {
  it('inserts exactly the granted role columns', () => {
    const query = dialect.sqlToQuery(
      staffRoleInsert(
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'Front desk',
        1,
      ),
    );
    expect(query.sql.replace(/\s+/g, ' ').trim()).toBe(
      'INSERT INTO app.staff_roles (organization_id, name, catalog_version) ' +
        'VALUES ($1, $2, $3) RETURNING id, name, catalog_version, ' +
        'to_char(created_at AT TIME ZONE \'UTC\', ' +
        '\'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"\') AS created_at',
    );
    expect(query.params).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'Front desk',
      1,
    ]);
    // The role id and the creation timestamp stay the database's to generate:
    // the insert column list is exactly the three granted columns.
    const inserted = query.sql.match(
      /INSERT INTO app\.staff_roles \(([^)]*)\)/,
    );
    expect(inserted?.[1]?.split(',').map((column) => column.trim())).toEqual([
      'organization_id',
      'name',
      'catalog_version',
    ]);
    // The creation timestamp is returned as the ISO-8601 instant the contract
    // publishes. A raw statement is not mapped by the ORM, so the value would
    // otherwise arrive in PostgreSQL's own text form, with the session's
    // timezone offset, and the contract would depend on the driver's decoding.
    expect(query.sql).toContain("to_char(created_at AT TIME ZONE 'UTC'");
  });

  it('inserts every granted permission in one statement with bound values', () => {
    const query = dialect.sqlToQuery(
      staffRolePermissionInsert(
        'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        ['members.read', 'plans.read'],
      )!,
    );
    expect(query.sql.replace(/\s+/g, ' ').trim()).toBe(
      'INSERT INTO app.staff_role_permissions (staff_role_id, permission_key) ' +
        'VALUES ($1, $2), ($3, $4)',
    );
    expect(query.params).toEqual([
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      'members.read',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      'plans.read',
    ]);
  });

  it('inserts nothing at all for a default-deny role', () => {
    expect(
      staffRolePermissionInsert('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', []),
    ).toBeNull();
  });

  it('binds edit proposals as a typed text array for every cardinality', () => {
    const empty = dialect.sqlToQuery(staffRolePermissionArray([]));
    expect(empty.sql).toBe('ARRAY[]::text[]');
    expect(empty.params).toEqual([]);

    const single = dialect.sqlToQuery(staffRolePermissionArray(['members.read']));
    expect(single.sql).toBe('ARRAY[$1]::text[]');
    expect(single.params).toEqual(['members.read']);

    const multiple = dialect.sqlToQuery(staffRolePermissionArray(['members.read', 'plans.read']));
    expect(multiple.sql).toBe('ARRAY[$1, $2]::text[]');
    expect(multiple.params).toEqual(['members.read', 'plans.read']);
  });
});
