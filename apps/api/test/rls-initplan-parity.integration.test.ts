import { sql } from 'drizzle-orm';

import type { DatabaseService } from '../src/database/database.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const {
  atlas, rif, suspendedOrg, atlasOne,
  dualUser, atlasOwner, atlasManager, zeroSiteManager, platformOnly, revokedManager,
  suspendedOwner,
} = customerFixture;

const previousVersion = '20261217113958';
const candidateVersion = '20261217140000';

const uCustomRole = id(800);
const uRevokedStaff = id(801);
const roleMembersRead = id(810);
const mCustomRole = id(820);
const mRevokedStaff = id(821);
const aCustomRole = id(830);
const revokedAt = new Date(Date.now() - 60_000);

const tables = [
  'app.announcement_sites', 'app.announcements', 'app.customers', 'app.membership_periods',
  'app.membership_plans', 'app.memberships', 'app.organization_cash_settings', 'app.organizations',
  'app.payment_reversals', 'app.payments', 'app.period_settlements', 'app.site_assignments',
  'app.sites', 'app.staff_memberships', 'app.staff_role_permissions', 'app.staff_roles',
  'private.credential_gates', 'private.platform_admins',
] as const;

const actors: Record<string, string> = {
  owner: atlasOwner,
  manager: atlasManager,
  'custom role': uCustomRole,
  'platform admin': platformOnly,
  'invitation recipient': dualUser,
  'suspended organization owner': suspendedOwner,
  'foreign organization': zeroSiteManager,
  'revoked staff': uRevokedStaff,
  'revoked manager': revokedManager,
  'null actor': '',
};

const settings: Record<string, Record<string, string>> = {
  none: {},
  'staff admin': { 'gymtrack.staff_admin_organization_id': atlas },
  'admin readiness': { 'gymtrack.admin_readiness_organization_id': atlas },
  'admin directory': { 'gymtrack.admin_directory_organization_ids': JSON.stringify([atlas, rif, suspendedOrg]) },
  invitation: {
    'gymtrack.invitation_organization_id': atlas,
    'gymtrack.auth_email': 'owner@example.test',
    'gymtrack.invitation_token_hash': 'a'.repeat(64),
  },
};

type Matrix = Record<string, Record<string, Record<string, number>>>;

async function seedParityFixture(admin: CustomerPostgresHarness['admin']) {
  await admin`INSERT INTO auth.users VALUES (${uCustomRole}), (${uRevokedStaff})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
    (${roleMembersRead}, ${atlas}, 'Members desk', 1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
    (${roleMembersRead}, 'members.read')`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, revoked_at) VALUES
    (${mCustomRole}, ${atlas}, ${uCustomRole}, NULL, ${roleMembersRead}, NULL),
    (${mRevokedStaff}, ${atlas}, ${uRevokedStaff}, 'manager', NULL, ${revokedAt})`;
  await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
    (${aCustomRole}, ${atlas}, ${mCustomRole}, ${atlasOne})`;
}

async function visibleCounts(database: DatabaseService, authUserId: string, values: Record<string, string>) {
  return database.withIdentity(authUserId, async (tx) => {
    for (const [name, value] of Object.entries(values)) {
      await tx.execute(sql`SELECT set_config(${name}, ${value}, true)`);
    }
    const counts: Record<string, number> = {};
    for (const table of tables) {
      const [row] = await tx.execute<{ visible: number }>(
        sql`SELECT count(*)::int AS visible FROM ${sql.raw(table)}`,
      );
      counts[table] = row?.visible ?? -1;
    }
    return counts;
  });
}

async function matrixAt(version: string) {
  const isolated = await startCustomerPostgres({ isolation: 'cluster', throughVersion: version });
  try {
    await seedParityFixture(isolated.admin);
    const matrix: Matrix = {};
    for (const [actorName, authUserId] of Object.entries(actors)) {
      matrix[actorName] = {};
      for (const [settingName, values] of Object.entries(settings)) {
        matrix[actorName][settingName] = await visibleCounts(isolated.database, authUserId, values);
      }
    }
    const policies = await isolated.admin<{ policyname: string; expression: string }[]>`
      SELECT schemaname || '.' || tablename || '.' || policyname AS policyname,
        coalesce(qual, '') || ' ' || coalesce(with_check, '') AS expression
      FROM pg_policies
      WHERE schemaname IN ('app', 'private')
      ORDER BY schemaname, tablename, policyname`;
    const unwrapped = policies
      .filter((row) => /(?<!SELECT\s)current_setting\(/i.test(row.expression))
      .map((row) => row.policyname);
    return { matrix, unwrapped };
  } finally {
    await isolated.close();
  }
}

let previous: Awaited<ReturnType<typeof matrixAt>>;
let candidate: Awaited<ReturnType<typeof matrixAt>>;

beforeAll(async () => {
  previous = await matrixAt(previousVersion);
  candidate = await matrixAt(candidateVersion);
}, 360_000);

it('keeps every actor and session-setting visibility unchanged after wrapping RLS settings in initplans', () => {
  expect(candidate.matrix).toEqual(previous.matrix);
  expect(previous.unwrapped.length).toBeGreaterThan(0);
  expect(candidate.unwrapped).toEqual([]);
  expect(previous.matrix.owner?.none?.['app.customers']).toBeGreaterThan(0);
  expect(previous.matrix.owner?.none?.['app.organizations']).toBeGreaterThan(0);
  expect(previous.matrix['platform admin']?.none?.['private.platform_admins']).toBe(1);
  expect(previous.matrix['custom role']?.none?.['app.customers']).toBeGreaterThan(0);
  for (const table of tables) {
    expect(candidate.matrix['null actor']?.none?.[table]).toBe(0);
    expect(candidate.matrix['revoked staff']?.none?.[table]).toBe(0);
  }
  expect(candidate.matrix['platform admin']?.none?.['app.customers']).toBe(0);
});
