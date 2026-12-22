import { sql } from 'drizzle-orm';

import type { DatabaseService } from '../../src/database/database.service.js';
import { customerFixture, id, type CustomerPostgresAdmin } from './customer-test-fixtures.js';

const {
  atlas, rif, suspendedOrg, provisioningOrg, atlasOne, atlasTwo, rifOnly,
  dualUser, atlasOwner, atlasManager, zeroSiteManager, platformOnly, revokedManager,
  suspendedOwner, provisioningOwner,
} = customerFixture;

const membersDeskUser = id(800);
const fullDeskUser = id(801);
const revokedDeskUser = id(802);
const noGymUser = id(803);
const revokedPlatformAdmin = id(804);
const gatedManager = id(805);
const invitee = id(806);
const summaryDeskUser = id(807);
const ownerAndDeskUser = id(808);
const inviteeEmail = 'invitee@example.test';
const inviteeTokenHash = 'a'.repeat(64);
const demoRequestKey = 'b'.repeat(64);
const demoRateBucket = 'parity-bucket';
const unknownOrganization = id(999);

export const parityActors: Record<string, string> = {
  owner: atlasOwner,
  manager: atlasManager,
  'manager of two gyms': dualUser,
  'manager without sites': zeroSiteManager,
  'manager with a pending password change': gatedManager,
  'custom role, members only': membersDeskUser,
  'custom role, every permission': fullDeskUser,
  'custom role, cash summary only': summaryDeskUser,
  'owner of one gym, custom role in another': ownerAndDeskUser,
  'revoked staff': revokedDeskUser,
  'revoked manager': revokedManager,
  'suspended organization owner': suspendedOwner,
  'provisioning organization owner': provisioningOwner,
  'platform admin': platformOnly,
  'revoked platform admin': revokedPlatformAdmin,
  'invitation recipient': invitee,
  'user without a gym': noGymUser,
  'null actor': '',
};

const readiness = 'gymtrack.admin_readiness_organization_id';
const directory = 'gymtrack.admin_directory_organization_ids';
const invitation = {
  'gymtrack.auth_email': inviteeEmail,
  'gymtrack.invitation_token_hash': inviteeTokenHash,
};

export const paritySettings: Record<string, Record<string, string>> = {
  none: {},
  'staff admin': { 'gymtrack.staff_admin_organization_id': atlas },
  'staff admin, wrong tenant': { 'gymtrack.staff_admin_organization_id': rif },
  'readiness, valid': { [readiness]: atlas },
  'readiness, wrong tenant': { [readiness]: unknownOrganization },
  'readiness, empty': { [readiness]: '' },
  'directory, valid': { [directory]: JSON.stringify([atlas, rif, suspendedOrg]) },
  'directory, wrong tenant': { [directory]: JSON.stringify([unknownOrganization]) },
  'directory, empty list': { [directory]: '[]' },
  'directory, empty': { [directory]: '' },
  'invitation, valid': { ...invitation, 'gymtrack.invitation_organization_id': provisioningOrg },
  'invitation, wrong tenant': { ...invitation, 'gymtrack.invitation_organization_id': atlas },
  'demo request': {
    'gymtrack.demo_request_idempotency_key_hash': demoRequestKey,
    'gymtrack.demo_rate_bucket': demoRateBucket,
  },
};

const writeSettings = new Set(['none', 'staff admin', 'readiness, valid', 'directory, valid', 'invitation, valid']);
const snapshotRowsPerOrganization = 2;

export async function seedParityFixture(admin: CustomerPostgresAdmin) {
  const hash = 'c'.repeat(64);
  await admin.begin(async (tx) => {
    await tx.unsafe(`
      SET LOCAL session_replication_role = replica;
      INSERT INTO auth.users SELECT unnest(ARRAY['${[membersDeskUser, fullDeskUser, revokedDeskUser, noGymUser,
        revokedPlatformAdmin, gatedManager, invitee, summaryDeskUser, ownerAndDeskUser].join("','")}']::uuid[]);
      INSERT INTO private.platform_admins(auth_user_id, revoked_at) VALUES ('${revokedPlatformAdmin}', '2026-01-01Z');
      INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
        ('${id(810)}', '${atlas}', 'Members desk', 1), ('${id(811)}', '${atlas}', 'Full desk', 1),
        ('${id(812)}', '${rif}', 'Rif desk', 1), ('${id(813)}', '${atlas}', 'Summary desk', 1);
      INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
        VALUES ('${id(810)}', 'members.read'), ('${id(812)}', 'members.read'), ('${id(813)}', 'payments.summary.read');
      INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
        SELECT '${id(811)}', unnest(ARRAY['members.read','members.create','members.update','plans.read','memberships.read',
          'memberships.create','memberships.update','periods.read','periods.generate','payments.read','payments.collect',
          'payments.summary.read']);
      INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, revoked_at) VALUES
        ('${id(820)}', '${atlas}', '${membersDeskUser}', NULL, '${id(810)}', NULL),
        ('${id(821)}', '${atlas}', '${fullDeskUser}', NULL, '${id(811)}', NULL),
        ('${id(822)}', '${atlas}', '${revokedDeskUser}', NULL, '${id(811)}', '2026-01-01Z'),
        ('${id(823)}', '${atlas}', '${gatedManager}', 'manager', NULL, NULL),
        ('${id(824)}', '${atlas}', '${summaryDeskUser}', NULL, '${id(813)}', NULL),
        ('${id(825)}', '${rif}', '${ownerAndDeskUser}', 'owner', NULL, NULL),
        ('${id(826)}', '${atlas}', '${ownerAndDeskUser}', NULL, '${id(810)}', NULL);
      INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
        ('${id(830)}', '${atlas}', '${id(820)}', '${atlasOne}'), ('${id(831)}', '${atlas}', '${id(821)}', '${atlasOne}'),
        ('${id(832)}', '${atlas}', '${id(823)}', '${atlasOne}'), ('${id(833)}', '${atlas}', '${id(824)}', '${atlasTwo}'),
        ('${id(834)}', '${atlas}', '${id(826)}', '${atlasOne}');
      INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id, revoked_at) VALUES
        ('${id(835)}', '${atlas}', '${id(820)}', '${atlasTwo}', '2026-01-01Z'),
        ('${id(836)}', '${atlas}', '${id(33)}', '${atlasTwo}', '2026-01-01Z');
      INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id, starts_on,
        ends_on_exclusive, due_date, price_minor) VALUES
        ('${id(840)}', '${atlas}', '${atlasOne}', '${id(50)}', '${id(70)}', '2026-10-01', '2026-11-01', '2026-10-01', 25000),
        ('${id(841)}', '${atlas}', '${atlasTwo}', '${id(51)}', '${id(71)}', '2026-10-01', '2026-11-01', '2026-10-01', 25000),
        ('${id(842)}', '${rif}', '${rifOnly}', '${id(52)}', '${id(72)}', '2026-10-01', '2026-11-01', '2026-10-01', 25000);
      INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_by_auth_user_id, collected_site_id) VALUES
        ('${id(850)}', '${atlas}', '${id(840)}', 25000, '2026-10-02Z', '${atlasManager}', '${atlasOne}'),
        ('${id(851)}', '${atlas}', '${id(841)}', 25000, '2026-10-02Z', '${atlasOwner}', '${atlasTwo}'),
        ('${id(852)}', '${rif}', '${id(842)}', 25000, '2026-10-02Z', '${dualUser}', '${rifOnly}'),
        ('${id(853)}', '${atlas}', '${id(840)}', 25000, '2026-10-03Z', '${fullDeskUser}', '${atlasOne}');
      INSERT INTO app.payment_reversals(id, organization_id, payment_id, reversed_by_auth_user_id, reason) VALUES
        ('${id(860)}', '${atlas}', '${id(850)}', '${atlasOwner}', 'Mistake'),
        ('${id(861)}', '${rif}', '${id(852)}', '${dualUser}', 'Mistake');
      INSERT INTO app.period_settlements(id, organization_id, membership_period_id, payment_id) VALUES
        ('${id(870)}', '${atlas}', '${id(841)}', '${id(851)}'), ('${id(871)}', '${atlas}', '${id(840)}', '${id(853)}'),
        ('${id(872)}', '${rif}', '${id(842)}', '${id(852)}');
      INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required) VALUES
        ('${atlas}', true), ('${rif}', false);
      INSERT INTO app.announcements(id, organization_id, created_by, title, body, targeted) VALUES
        ('${id(880)}', '${atlas}', '${atlasOwner}', 'Everyone', 'Body', false),
        ('${id(881)}', '${atlas}', '${atlasOwner}', 'Site two', 'Body', true),
        ('${id(882)}', '${rif}', '${dualUser}', 'Rif', 'Body', false);
      INSERT INTO app.announcement_sites(organization_id, announcement_id, site_id) VALUES
        ('${atlas}', '${id(881)}', '${atlasTwo}'), ('${rif}', '${id(882)}', '${rifOnly}');
      INSERT INTO private.audit_events(id, event_type, actor_auth_user_id, organization_id) VALUES
        ('${id(890)}', 'parity.member', '${atlasOwner}', '${atlas}'), ('${id(891)}', 'parity.admin', '${platformOnly}', NULL);
      INSERT INTO private.demo_request_rate_limits(bucket_key) VALUES ('${demoRateBucket}'), ('other-bucket');
      INSERT INTO private.demo_request_receipts(idempotency_key_hash, request_fingerprint) VALUES
        ('${demoRequestKey}', '${hash}'), ('${'d'.repeat(64)}', '${hash}');
      INSERT INTO private.demo_requests(id, full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
        VALUES ('${id(900)}', 'Demo', 'demo@example.test', '+212600000009', 'Demo Gym', '${demoRequestKey}', '${hash}');
      INSERT INTO private.provisioning_operations(id, application_id, claimed_decision_version, organization_id,
        reserved_principal_id, auth_user_id, status, stage) VALUES
        ('${id(901)}', '${id(900)}', 0, '${provisioningOrg}', '${provisioningOwner}', '${provisioningOwner}', 'finalized', 'finalized');
      INSERT INTO private.staff_provisioning_operations(id, organization_id, actor_auth_user_id, reserved_principal_id,
        idempotency_key_hash, request_fingerprint, display_name, contact_email, custom_role_id, site_ids, status) VALUES
        ('${id(902)}', '${atlas}', '${atlasOwner}', '${membersDeskUser}', '${hash}', '${hash}', 'Desk', 'desk@example.test',
          '${id(810)}', ARRAY['${atlasOne}']::uuid[], 'reserved'),
        ('${id(903)}', '${rif}', '${dualUser}', '${noGymUser}', '${hash}', '${hash}', 'Desk', 'rif-desk@example.test',
          '${id(812)}', ARRAY['${rifOnly}']::uuid[], 'reserved');
      INSERT INTO private.credential_gates(auth_user_id, generation, state, organization_id, issued_at, expires_at,
        invalid_before, completed_at) VALUES
        ('${gatedManager}', 1, 'change_required', '${atlas}', '2026-12-01Z', '2026-12-04Z', '2026-12-01Z', NULL),
        ('${fullDeskUser}', 1, 'completed', '${atlas}', '2026-12-01Z', '2026-12-04Z', '2026-12-01Z', '2026-12-02Z'),
        ('${suspendedOwner}', 1, 'completed', '${suspendedOrg}', '2026-12-01Z', '2026-12-04Z', '2026-12-01Z', '2026-12-02Z');
      INSERT INTO private.credential_delivery_intents(id, auth_user_id, generation, organization_id, status) VALUES
        ('${id(904)}', '${gatedManager}', 1, '${atlas}', 'pending'),
        ('${id(905)}', '${suspendedOwner}', 1, '${suspendedOrg}', 'sent');
      INSERT INTO private.idempotency_requests(id, organization_id, actor_auth_user_id, operation, idempotency_key,
        request_hash, resource_type, resource_id) VALUES
        ('${id(906)}', '${atlas}', '${atlasOwner}', 'payment', 'one', '${hash}', 'payment', '${id(850)}'),
        ('${id(907)}', '${atlas}', '${fullDeskUser}', 'payment', 'two', '${hash}', 'payment', '${id(853)}');
      INSERT INTO private.owner_cash_codes(auth_user_id, verifier) VALUES ('${atlasOwner}', 'x'), ('${suspendedOwner}', 'x');
      INSERT INTO private.owner_first_sites(organization_id, operation_id, site_id, name, timezone) VALUES
        ('${atlas}', '${id(908)}', '${atlasOne}', 'Atlas One', 'Africa/Casablanca');
      INSERT INTO private.staff_cash_pins(organization_id, auth_user_id) VALUES
        ('${atlas}', '${atlasManager}'), ('${atlas}', '${fullDeskUser}'), ('${rif}', '${dualUser}');
      INSERT INTO private.staff_cash_pin_verifiers(organization_id, auth_user_id, verifier) VALUES
        ('${atlas}', '${atlasManager}', 'x'), ('${atlas}', '${fullDeskUser}', 'x'), ('${rif}', '${dualUser}', 'x');
      INSERT INTO private.staff_role_edit_intents(id, organization_id, role_id, actor_auth_user_id, source_revision,
        proposed_permissions, impact_snapshot, expires_at) VALUES
        ('${id(909)}', '${atlas}', '${id(810)}', '${atlasOwner}', 1, ARRAY['members.read'], '{}', '2099-01-01Z');
      INSERT INTO private.staff_assignment_edit_intents(id, organization_id, staff_membership_id, actor_auth_user_id,
        source_revision, custom_role_id, site_ids, role_permission_fingerprint, expires_at) VALUES
        ('${id(910)}', '${atlas}', '${id(820)}', '${atlasOwner}', 1, '${id(810)}', ARRAY['${atlasOne}']::uuid[], 'x', '2099-01-01Z');
      INSERT INTO private.staff_invitations(id, organization_id, target_email, target_role, token_hash,
        issued_by_auth_user_id, expires_at) VALUES
        ('${id(911)}', '${provisioningOrg}', '${inviteeEmail}', 'owner', '${inviteeTokenHash}', '${platformOnly}', '2099-01-01Z');
    `);
    const [projection] = await tx`SELECT to_regclass('app.dashboard_cash_daily') IS NOT NULL AS present`;
    if (projection?.present) {
      await tx.unsafe(`
        INSERT INTO app.dashboard_cash_site_state(organization_id, site_id, ready, rebuilt_at)
          SELECT organization_id, id, true, now() FROM app.sites ON CONFLICT DO NOTHING;
        INSERT INTO app.dashboard_cash_collectors(organization_id, site_id, collector_auth_user_id)
          SELECT DISTINCT organization_id, collected_site_id, recorded_by_auth_user_id FROM app.payments;
        INSERT INTO app.dashboard_cash_daily(organization_id, site_id, event_day, collector_auth_user_id, net_count, net_amount_minor)
          SELECT organization_id, collected_site_id, '2026-10-02', recorded_by_auth_user_id, 1, 25000 FROM app.payments
          ON CONFLICT DO NOTHING;
      `);
    }
  });
}

type ProbedTable = {
  relation: string;
  key: string[];
  readable: string[];
  insertable: string[];
  updatable: string[];
  deletable: boolean;
};

const attempt = (label: string, statement: string) => `
    BEGIN
      ${statement};
      GET DIAGNOSTICS affected = ROW_COUNT;
      RAISE SQLSTATE 'PT001';
    EXCEPTION
      WHEN SQLSTATE 'PT001' THEN outcomes := outcomes || jsonb_build_array('${label} ' || affected);
      WHEN OTHERS THEN outcomes := outcomes || jsonb_build_array('${label} ' || SQLSTATE);
    END;`;

function probeFunction(table: ProbedTable, name: string) {
  const { relation, key, readable, insertable, updatable, deletable } = table;
  const match = key.map((column) => `target.${column} = source.${column}`).join(' AND ');
  const insert = `INSERT INTO ${relation} (${insertable.join(', ')}) VALUES (${insertable.map((column) => `source.${column}`).join(', ')})`;
  return `CREATE FUNCTION parity.${name}(writes boolean) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
    SET plan_cache_mode = force_generic_plan AS $probe$
  DECLARE visible jsonb := '[]'; outcomes jsonb := '[]'; source ${relation}%ROWTYPE; affected integer;
  BEGIN
    ${readable.length === 0 ? '' : `SELECT coalesce(jsonb_agg(line ORDER BY line), '[]') INTO visible
      FROM (SELECT jsonb_build_object(${readable.map((column) => `'${column}', target.${column}`).join(', ')})::text AS line
        FROM ${relation} target) lines;`}
    FOR source IN SELECT (jsonb_populate_record(NULL::${relation}, snapshot.content)).*
      FROM parity.snapshot snapshot WHERE writes AND snapshot.relation = '${relation}' ORDER BY snapshot.position LOOP
      ${updatable.length === 0 ? '' : attempt('update', `UPDATE ${relation} target SET ${updatable[0]} = source.${updatable[0]} WHERE ${match}`)}
      ${insertable.length === 0 ? '' : attempt('insert', insert)}
      ${insertable.length === 0 || readable.length === 0 ? '' : attempt('insert returning', `${insert} RETURNING ${readable[0]} INTO source.${readable[0]}`)}
      ${deletable ? attempt('delete', `DELETE FROM ${relation} target WHERE ${match}`) : ''}
    END LOOP;
    RETURN jsonb_build_object('visible', visible, 'outcomes', outcomes);
  END $probe$`;
}

export async function installParityProbes(admin: CustomerPostgresAdmin): Promise<ProbedTable[]> {
  const tables = await admin<ProbedTable[]>`
    SELECT format('%I.%I', space.nspname, relation.relname) AS relation,
      (SELECT array_agg(quote_ident(attribute.attname) ORDER BY attribute.attnum) FROM pg_index primary_key
        JOIN pg_attribute attribute ON attribute.attrelid = relation.oid AND attribute.attnum = ANY (primary_key.indkey)
        WHERE primary_key.indrelid = relation.oid AND primary_key.indisprimary) AS key,
      coalesce(privileges.readable, '{}') AS readable, coalesce(privileges.insertable, '{}') AS insertable,
      coalesce(privileges.updatable, '{}') AS updatable,
      has_table_privilege('gymtrack_runtime', relation.oid, 'DELETE') AS deletable
    FROM pg_class relation
    JOIN pg_namespace space ON space.oid = relation.relnamespace
    CROSS JOIN LATERAL (
      SELECT array_agg(quote_ident(attname) ORDER BY attnum)
          FILTER (WHERE has_column_privilege('gymtrack_runtime', relation.oid, attnum, 'SELECT')) AS readable,
        array_agg(quote_ident(attname) ORDER BY attnum)
          FILTER (WHERE has_column_privilege('gymtrack_runtime', relation.oid, attnum, 'INSERT')) AS insertable,
        array_agg(quote_ident(attname) ORDER BY attnum)
          FILTER (WHERE has_column_privilege('gymtrack_runtime', relation.oid, attnum, 'UPDATE')) AS updatable
      FROM pg_attribute WHERE attrelid = relation.oid AND attnum > 0 AND NOT attisdropped
    ) privileges
    WHERE space.nspname IN ('app', 'private') AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND (privileges.readable IS NOT NULL OR privileges.insertable IS NOT NULL OR privileges.updatable IS NOT NULL)
    ORDER BY 1`;
  await admin.unsafe(`CREATE SCHEMA parity;
    CREATE TABLE parity.snapshot(relation text, position integer, content jsonb, PRIMARY KEY (relation, position));`);
  for (const [index, table] of tables.entries()) {
    await admin.unsafe(`INSERT INTO parity.snapshot
      SELECT '${table.relation}', row_number() OVER (ORDER BY content), content FROM (
        SELECT to_jsonb(seeded) AS content, row_number() OVER (
          PARTITION BY to_jsonb(seeded) ->> 'organization_id' ORDER BY ${table.key.join(', ')}) AS place
        FROM ${table.relation} seeded) ranked
      WHERE place <= ${snapshotRowsPerOrganization} OR '${table.relation}' = 'app.organizations'`);
    await admin.unsafe(probeFunction(table, `probe_${index}`));
  }
  await admin.unsafe(`CREATE FUNCTION parity.probe(writes boolean) RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $probe$
      SELECT jsonb_build_object(${tables.map((table, index) => `'${table.relation}', parity.probe_${index}(writes)`).join(', ')})
    $probe$;
    GRANT USAGE ON SCHEMA parity TO gymtrack_runtime;
    GRANT SELECT ON parity.snapshot TO gymtrack_runtime;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA parity TO gymtrack_runtime`);
  return tables;
}

export type ParityProbe = Record<string, { visible: string[]; outcomes: string[] }>;
export type ParityMatrix = Record<string, Record<string, ParityProbe>>;

export async function collectParityMatrix(databases: DatabaseService[], withWrites: boolean): Promise<ParityMatrix> {
  const matrix: ParityMatrix = Object.fromEntries(Object.keys(parityActors).map((actor) => [actor, {}]));
  const combinations = Object.entries(parityActors).flatMap(([actor, authUserId]) =>
    Object.entries(paritySettings).map(([setting, values]) => ({ actor, authUserId, setting, values })));
  await Promise.all(databases.map(async (database, worker) => {
    for (const { actor, authUserId, setting, values } of combinations.filter((_, index) => index % databases.length === worker)) {
      const probe = await database.withIdentityWrite(authUserId, async (tx) => {
        for (const [name, value] of Object.entries(values)) {
          await tx.execute(sql`SELECT set_config(${name}, ${value}, true)`);
        }
        const [row] = await tx.execute<{ probe: ParityProbe }>(
          sql`SELECT parity.probe(${withWrites && writeSettings.has(setting)}) AS probe`,
        );
        return row?.probe;
      });
      if (!probe) throw new Error('The parity probe returned no row');
      matrix[actor] = { ...matrix[actor], [setting]: probe };
    }
  }));
  return matrix;
}

export function parityDifferences(previous: ParityMatrix, candidate: ParityMatrix): string[] {
  const differences: string[] = [];
  for (const actor of Object.keys(parityActors)) {
    for (const setting of Object.keys(paritySettings)) {
      const before = previous[actor]?.[setting] ?? {};
      const after = candidate[actor]?.[setting] ?? {};
      for (const relation of new Set([...Object.keys(before), ...Object.keys(after)])) {
        for (const kind of ['visible', 'outcomes'] as const) {
          if (JSON.stringify(before[relation]?.[kind]) !== JSON.stringify(after[relation]?.[kind])) {
            differences.push(`${actor} / ${setting} / ${relation} / ${kind}`);
          }
        }
      }
    }
  }
  return differences;
}
