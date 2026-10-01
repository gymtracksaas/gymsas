import assert from 'node:assert/strict';

import { createHash } from 'node:crypto';

import { readFileSync, readdirSync } from 'node:fs';

import { createRequire } from 'node:module';

import { resolve } from 'node:path';

import { pathToFileURL } from 'node:url';

import { verifyMigrationTarget } from './assert-target.mjs';

const migrations = new URL(
  '../../supabase/migrations/',
  import.meta.url,
);

const compareStrings = (a, b) =>
  a.localeCompare(b);

export const businessTables = [
  'organizations',
  'site_assignments',
  'sites',
  'staff_memberships',
];

export const expectedPolicies = JSON.parse(
  readFileSync(
    new URL(
      './context-policies.json',
      import.meta.url,
    ),
    'utf8',
  ),
);

export const expectedBusinessCatalog = JSON.parse(
  readFileSync(
    new URL(
      './business-catalog.json',
      import.meta.url,
    ),
    'utf8',
  ),
);

// Operator-supplied authorized read-only DEV audit captured 2026-10-01.
// The expected automatic runtime-role membership remains a post-apply check.
export const migrationCreatorContracts = {
  dev: {
    verified: true,
    name: 'postgres',
    kind: 'createrole16',
    grantor: 'supabase_admin',
    serverMajor: 17,
  },
};

export const pg16CreatorFixture =
  Object.freeze({
    verified: true,
    name: 'gymtrack_migrator',
    kind: 'createrole16',
    grantor: 'postgres',
    serverMajor: 16,
  });

export function verifyCreatorPrerequisites(
  state,
  contract,
) {
  assert.ok(
    contract?.verified,
    'DEV creator contract unverified',
  );

  assert.equal(
    contract.kind,
    'createrole16',
  );

  assert.equal(
    state.migrationCreator.currentUser,
    contract.name,
    'Unexpected migration current_user',
  );

  assert.equal(
    state.migrationCreator.sessionUser,
    contract.name,
    'Unexpected migration session_user',
  );

  assert.equal(
    state.migrationCreator.rolname,
    contract.name,
  );

  assert.equal(
    state.migrationCreator.rolsuper,
    false,
    'Migration creator must not be superuser',
  );

  assert.equal(
    state.migrationCreator.rolcreaterole,
    true,
    'Migration creator requires CREATEROLE',
  );

  assert.equal(
    state.migrationCreator.serverMajor,
    contract.serverMajor,
    'Unsupported PostgreSQL version',
  );

  assert.ok(
    state.migrationCreator.serverMajor >= 16,
    'PostgreSQL 16+ is required for this creator contract',
  );

  assert.equal(
    typeof contract.grantor,
    'string',
  );
}

const approved = {
  '20260928225500_create_organizations.sql':
    'aa35c76a2ceb0fcfc2ed5bd09aaed62213811664ffcf4d7df9416404983e095b',

  '20260929120000_secure_organizations_runtime.sql':
    '51c9b3ce46f05a3c153503cd065d79ddf6cdc99cf0dcd6b471a4f121dfca1a8a',

  // Wave 1 auth access foundation (MR !37, reviewed): reconciles
  // organizations into app plus sites/staff_memberships/site_assignments.
  // Registered here so the catalog still fails closed on any other drift.
  '20260930120000_auth_access_foundation.sql':
    'db17971535a750e0a1afb7502dfea2b36701dda52101a0e034d449ce15eb5069',

  // Proposed reviewed range: activation remains gated by MR approval.
  '20261001100914_database_security_foundation.sql':
    '481ea3d159b4fe843dc13e38e5237ebac036c02a16780792b4b30262a1786d72',

  '20261001134401_admin_metadata_crud.sql':
    'bdc271236d604b2cf3e278ad716614f1125e106b0f7209d6928096d02a420198',
};

const versions =
  Object.keys(approved).map(
    name => name.slice(0, 14),
  );

export function verifyLocalMigrations() {
  assert.deepEqual(
    readdirSync(migrations)
      .filter(
        name => name.endsWith('.sql'),
      )
      .sort(compareStrings),

    Object.keys(approved)
      .sort(compareStrings),
  );

  for (
    const [name, hash]
    of Object.entries(approved)
  ) {
    // Git may check out SQL as CRLF on Windows;
    // the reviewed source content is LF.
    assert.equal(
      createHash('sha256')
        .update(
          readFileSync(
            new URL(
              name,
              migrations,
            ),
            'utf8',
          ).replace(
            /\r\n/g,
            '\n',
          ),
        )
        .digest('hex'),
      hash,
    );
  }
}

export function verifySnapshot(
  phase,
  state,
  creatorContract = 'dev',
) {
  // postgres-js Result arrays carry a custom prototype;
  // compare catalog data.
  state =
    JSON.parse(
      JSON.stringify(state),
    );

  assert.ok(
    ['before', 'after'].includes(
      phase,
    ),
  );

  const history =
    state.history.map(
      row => row.version,
    );

  if (
    phase === 'after'
  ) {
    // Post-apply proof requires the full reviewed catalog, in order.
    assert.deepEqual(
      history,
      versions,
    );
  } else {
    // Pre-apply proof accepts DEV at any reviewed prefix
    // of the catalog (pre-security, security-only, or
    // already fully migrated); the exact expected table
    // location below is still driven by that history.
    assert.ok(
      history.length >= 1 &&
      history.length <=
        versions.length,
    );

    assert.deepEqual(
      history,
      versions.slice(
        0,
        history.length,
      ),
    );
  }

  const securityApplied =
    history.includes(
      versions[1],
    );

  const authFoundationApplied =
    history.includes(
      versions[2],
    );

  const runtimeApplied =
    history.includes(
      versions[3],
    );

  const adminApplied =
    history.includes(
      versions[4],
    );

  const creator =
    typeof creatorContract ===
      'string'
      ? migrationCreatorContracts[
          creatorContract
        ]
      : creatorContract;

  if (
    typeof creatorContract ===
    'string'
  ) {
    assert.ok(
      creator,
      `Unknown migration-creator contract: ${creatorContract}`,
    );
  }

  verifyCreatorPrerequisites(
    state,
    creator,
  );

  const expectedSchema =
    authFoundationApplied
      ? 'app'
      : securityApplied
        ? 'app_private'
        : 'public';

  // Exactly one organizations table may exist:
  // duplicates across schemas (incomplete move)
  // or a missing table both fail here.
  assert.equal(
    state.tables.length,
    1,
  );

  const table =
    state.tables[0];

  // Canonical location comes from the organizations table
  // row itself, never from mere schema existence:
  // app_private may persist after Wave 1 moves the table
  // out of it.
  assert.equal(
    table.schema,
    expectedSchema,
  );

  assert.equal(
    table.owner,
    'postgres',
  );

  assert.equal(
    table.rls,
    true,
  );

  assert.equal(
    table.force_rls,
    securityApplied,
  );

  // privateSchema is historical evidence that the
  // security migration ran, not the location source
  // of truth.
  assert.equal(
    state.privateSchema,
    securityApplied,
  );

  if (
    runtimeApplied
  ) {
    const contextPolicies =
      state.policies.filter(
        policy =>
          policy.policyname
            .startsWith(
              'context_',
            ),
      );

    assert.deepEqual(
      contextPolicies.map(
        policy => ({
          ...policy,
          qual:
            policy.qual
              .replace(
                /\s+/g,
                ' ',
              )
              .trim(),
        }),
      ),
      expectedPolicies,
    );

    const adminPolicies =
      state.policies.filter(
        policy =>
          !policy.policyname
            .startsWith(
              'context_',
            ),
      );

    if (
      adminApplied
    ) {
      assert.deepEqual(
        state.privateTables.map(
          row => ({
            name: row.name,
            rls: row.rls,
            force_rls:
              row.force_rls,
          }),
        ),
        [
          {
            name:
              'audit_events',
            rls: true,
            force_rls: true,
          },
          {
            name:
              'platform_admins',
            rls: true,
            force_rls: true,
          },
          {
            name:
              'staff_invitations',
            rls: true,
            force_rls: true,
          },
        ],
      );

      assert.deepEqual(
        adminPolicies.map(
          policy => [
            policy.tablename,
            policy.policyname,
            policy.roles,
            policy.cmd,
          ],
        ),
        [
          [
            'organizations',
            'admin_organizations_insert',
            [
              'gymtrack_runtime',
            ],
            'INSERT',
          ],
          [
            'organizations',
            'admin_organizations_select',
            [
              'gymtrack_runtime',
            ],
            'SELECT',
          ],
          [
            'organizations',
            'admin_organizations_update',
            [
              'gymtrack_runtime',
            ],
            'UPDATE',
          ],
          [
            'platform_admins',
            'platform_admins_self_select',
            [
              'gymtrack_runtime',
            ],
            'SELECT',
          ],
          [
            'sites',
            'admin_sites_insert',
            [
              'gymtrack_runtime',
            ],
            'INSERT',
          ],
          [
            'sites',
            'admin_sites_select',
            [
              'gymtrack_runtime',
            ],
            'SELECT',
          ],
          [
            'sites',
            'admin_sites_update',
            [
              'gymtrack_runtime',
            ],
            'UPDATE',
          ],
        ],
      );

      for (
        const policy
        of adminPolicies
      ) {
        assert.equal(
          policy.permissive,
          'PERMISSIVE',
        );

        const expression =
          `${
            policy.qual ??
            ''
          } ${
            policy.with_check ??
            ''
          }`;

        assert.match(
          expression,
          policy.tablename ===
            'platform_admins'
            ? /gymtrack\.auth_user_id/
            : /private\.platform_admins/,
        );

        if (
          policy.policyname ===
          'admin_organizations_insert'
        ) {
          assert.match(
            expression,
            /provisioning/,
          );
        }
      }
    } else {
      assert.deepEqual(
        adminPolicies,
        [],
      );
    }
  } else {
    assert.equal(
      state.policies.length,
      0,
    );
  }

  if (
    authFoundationApplied
  ) {
    assert.deepEqual(
      state.businessTables,
      businessTables.map(
        name => ({
          name,
          schema: 'app',
          owner: 'postgres',
          rls:
            name ===
              'organizations' ||
            runtimeApplied,
          force_rls:
            name ===
              'organizations' ||
            runtimeApplied,
        }),
      ),
    );

    if (
      adminApplied
    ) {
      const catalog =
        state.businessCatalog;

      assert.deepEqual(
        catalog.columns.filter(
          row =>
            row.column !==
            'status',
        ),
        expectedBusinessCatalog
          .columns,
      );

      assert.deepEqual(
        catalog.constraints
          .filter(
            row =>
              row.constraint_name !==
              'organizations_status_check',
          ),
        expectedBusinessCatalog
          .constraints,
      );

      assert.deepEqual(
        catalog.indexes,
        expectedBusinessCatalog
          .indexes,
      );

      assert.deepEqual(
        catalog.columns.filter(
          row =>
            row.column ===
            'status',
        ),
        [
          {
            name:
              'organizations',
            position: 10,
            column: 'status',
            type:
              'character varying(20)',
            required: true,
            default:
              "'provisioning'::character varying",
          },
        ],
      );

      const statusConstraint =
        catalog.constraints
          .filter(
            row =>
              row.constraint_name ===
              'organizations_status_check',
          );

      assert.equal(
        statusConstraint.length,
        1,
      );

      assert.equal(
        statusConstraint[0]
          .name,
        'organizations',
      );

      for (
        const status
        of [
          'provisioning',
          'active',
          'suspended',
        ]
      ) {
        assert.ok(
          statusConstraint[0]
            .definition
            .includes(status),
        );
      }
    } else {
      assert.deepEqual(
        state.businessCatalog,
        expectedBusinessCatalog,
      );
    }

    assert.equal(
      state.invalidConstraints
        .length,
      0,
    );

    assert.equal(
      state.invalidIndexes
        .length,
      0,
    );
  }

  if (
    runtimeApplied
  ) {
    assert.deepEqual(
      state.runtimeRoles,
      [
        {
          rolname:
            'gymtrack_runtime',
          rolsuper: false,
          rolbypassrls: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolreplication: false,
          rolinherit: false,
        },
      ],
    );

    const memberships =
      state.roleMemberships;

    for (
      const membership
      of memberships
    ) {
      assert.deepEqual(
        Object.keys(
          membership,
        ).sort(
          compareStrings,
        ),
        [
          'admin_option',
          'grantor',
          'inherit_option',
          'member',
          'role',
          'set_option',
        ].sort(
          compareStrings,
        ),
      );

      assert.equal(
        typeof membership
          .admin_option,
        'boolean',
      );

      assert.equal(
        typeof membership
          .inherit_option,
        'boolean',
      );

      assert.equal(
        typeof membership
          .set_option,
        'boolean',
      );
    }

    // Runtime may never be a member of another role.
    // That is the privileged direction and is forbidden
    // regardless of membership options.
    assert.deepEqual(
      memberships.filter(
        row =>
          row.member ===
          'gymtrack_runtime',
      ),
      [],
    );

    const inbound =
      memberships.filter(
        row =>
          row.role ===
          'gymtrack_runtime',
      );

    assert.deepEqual(
      inbound,
      [
        {
          role:
            'gymtrack_runtime',
          member:
            creator.name,
          grantor:
            creator.grantor,
          admin_option: true,
          inherit_option:
            false,
          set_option: false,
        },
      ],
    );

    assert.equal(
      state.runtimeSchemaUsage,
      true,
    );

    assert.equal(
      state.runtimeSchemaCreate,
      false,
    );

    assert.equal(
      state.runtimePrivateUsage,
      false,
    );

    assert.equal(
      state.runtimePrivateCreate,
      false,
    );

    assert.deepEqual(
      state.runtimeGrants,
      businessTables.map(
        name => ({
          name,
          select: true,
          writes:
            adminApplied &&
            [
              'organizations',
              'sites',
            ].includes(name),
        }),
      ),
    );

    if (
      adminApplied
    ) {
      assert.deepEqual(
        state.adminCatalog,
        {
          table: [
            {
              schema:
                'private',
              name:
                'platform_admins',
              owner:
                creator.name,
              rls: true,
              force_rls: true,
            },
          ],

          privateUsage: true,

          privateCreate:
            false,

          tableSelect: true,

          tableWrites:
            false,

          columns: [
            [
              'auth_user_id',
              'uuid',
              true,
            ],
            [
              'granted_at',
              'timestamp with time zone',
              true,
            ],
            [
              'granted_by_auth_user_id',
              'uuid',
              false,
            ],
            [
              'revoked_at',
              'timestamp with time zone',
              false,
            ],
            [
              'revoked_by_auth_user_id',
              'uuid',
              false,
            ],
          ],

          constraints: [
            'platform_admins_auth_user_id_fkey',
            'platform_admins_pkey',
            'platform_admins_granted_by_auth_user_id_fkey',
            'platform_admins_revoked_by_auth_user_id_fkey',
          ].sort(
            compareStrings,
          ),

          organizationUpdateColumns:
            [
              'name',
              'phone',
              'email',
              'currency',
              'timezone',
              'updated_at',
            ].sort(
              compareStrings,
            ),

          siteUpdateColumns:
            [
              'name',
              'timezone',
              'updated_at',
            ].sort(
              compareStrings,
            ),

          organizationInsert:
            true,

          siteInsert:
            true,

          organizationDelete:
            false,

          siteDelete:
            false,

          broadGrants: [],

          schemaBroadGrants:
            [],
        },
      );
    } else {
      assert.equal(
        state.adminCatalog,
        undefined,
      );
    }

    assert.deepEqual(
      state.extraRuntimeGrants,
      [],
    );

    assert.deepEqual(
      state.privateGrants,
      [],
    );

    assert.deepEqual(
      state.dataApiExposure,
      [],
    );

    assert.equal(
      state.broadBusinessGrants
        .length,
      0,
    );

    assert.deepEqual(
      state.businessEffectiveGrants,
      [
        'anon',
        'authenticated',
        'service_role',
      ].flatMap(
        rolname =>
          businessTables.map(
            name => ({
              rolname,
              name,
              allowed: false,
            }),
          ),
      ),
    );
  } else {
    assert.deepEqual(
      state.runtimeRoles,
      [],
    );
  }

  if (
    securityApplied
  ) {
    assert.equal(
      state.broadGrants.length,
      0,
    );

    assert.deepEqual(
      state.effectiveGrants
        .map(
          row =>
            row.rolname,
        )
        .sort(
          compareStrings,
        ),
      [
        'anon',
        'authenticated',
        'service_role',
      ],
    );

    assert.equal(
      state.effectiveGrants
        .some(
          row =>
            row.allowed,
        ),
      false,
    );
  }

  return {
    history,

    location:
      `${table.schema}.organizations`,

    rls:
      table.rls,

    forceRls:
      table.force_rls,

    owner:
      table.owner,

    policies:
      state.policies.length,

    securityApplied,

    authFoundationApplied,

    runtimeApplied,

    adminApplied,
  };
}

export async function inspectCatalog(
  tx,
  creatorContract = 'dev',
) {
  const creator =
    typeof creatorContract ===
      'string'
      ? migrationCreatorContracts[
          creatorContract
        ]
      : creatorContract;

  assert.ok(
    creator?.verified,
    'DEV creator contract unverified',
  );

  const [server] =
    await tx`
      SELECT
        current_setting(
          'server_version_num'
        )::int AS version
    `;

  const tablePrivileges =
    server.version >=
    170000
      ? 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN'
      : 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER';

  const history =
    await tx`
      SELECT version
      FROM supabase_migrations.schema_migrations
      ORDER BY version
    `;

  const tables =
    await tx`
      SELECT
        n.nspname AS schema,
        pg_get_userbyid(
          c.relowner
        ) AS owner,
        c.relrowsecurity AS rls,
        c.relforcerowsecurity AS force_rls
      FROM pg_class c
      JOIN pg_namespace n
        ON n.oid = c.relnamespace
      WHERE
        c.relname = 'organizations'
        AND c.relkind IN ('r', 'p')
    `;

  const [schema] =
    await tx`
      SELECT EXISTS(
        SELECT 1
        FROM pg_namespace
        WHERE nspname = 'app_private'
      ) AS present
    `;

  const policies =
    await tx`
      SELECT
        tablename,
        policyname,
        permissive,
        roles,
        cmd,
        qual,
        with_check
      FROM pg_policies
      WHERE
        (
          schemaname IN (
            'public',
            'app_private',
            'app'
          )
          AND tablename =
            ANY(
              ${tx.array(
                businessTables,
              )}::text[]
            )
        )
        OR (
          schemaname =
            'private'
          AND tablename =
            'platform_admins'
        )
      ORDER BY
        tablename,
        policyname
    `;

  // Grant checks follow the canonical table location
  // derived from live migration history
  // (public -> app_private -> app).
  const historyVersions =
    history.map(
      row => row.version,
    );

  const securityApplied =
    historyVersions.includes(
      versions[1],
    );

  const organizationSchema =
    historyVersions.includes(
      versions[2],
    )
      ? 'app'
      : securityApplied
        ? 'app_private'
        : 'public';

  const organizationRelation =
    `${organizationSchema}.organizations`;

  const broadGrants =
    await tx`
      SELECT
        'schema' AS object,
        a.privilege_type
      FROM pg_namespace n
      CROSS JOIN LATERAL
        aclexplode(
          COALESCE(
            n.nspacl,
            acldefault(
              'n',
              n.nspowner
            )
          )
        ) a
      WHERE
        n.nspname =
          ${organizationSchema}
        AND (
          a.grantee = 0
          OR a.grantee IN (
            SELECT oid
            FROM pg_roles
            WHERE rolname IN (
              'anon',
              'authenticated',
              'service_role'
            )
          )
        )

      UNION ALL

      SELECT
        'table',
        a.privilege_type
      FROM pg_class c
      JOIN pg_namespace n
        ON n.oid = c.relnamespace
      CROSS JOIN LATERAL
        aclexplode(
          COALESCE(
            c.relacl,
            acldefault(
              'r',
              c.relowner
            )
          )
        ) a
      WHERE
        n.nspname =
          ${organizationSchema}
        AND c.relname =
          'organizations'
        AND (
          a.grantee = 0
          OR a.grantee IN (
            SELECT oid
            FROM pg_roles
            WHERE rolname IN (
              'anon',
              'authenticated',
              'service_role'
            )
          )
        )

      UNION ALL

      SELECT
        'column',
        a.privilege_type
      FROM pg_attribute at
      JOIN pg_class c
        ON c.oid =
          at.attrelid
      JOIN pg_namespace n
        ON n.oid =
          c.relnamespace
      CROSS JOIN LATERAL
        aclexplode(
          at.attacl
        ) a
      WHERE
        n.nspname =
          ${organizationSchema}
        AND c.relname =
          'organizations'
        AND (
          a.grantee = 0
          OR a.grantee IN (
            SELECT oid
            FROM pg_roles
            WHERE rolname IN (
              'anon',
              'authenticated',
              'service_role'
            )
          )
        )
    `;

  const effectiveGrants =
    securityApplied
      ? await tx`
          SELECT
            r.rolname,
            (
              has_schema_privilege(
                r.oid,
                ${organizationSchema},
                'USAGE'
              )
              OR has_schema_privilege(
                r.oid,
                ${organizationSchema},
                'CREATE'
              )
              OR has_table_privilege(
                r.oid,
                ${organizationRelation},
                ${tablePrivileges}
              )
              OR has_any_column_privilege(
                r.oid,
                ${organizationRelation},
                'SELECT,INSERT,UPDATE,REFERENCES'
              )
            ) AS allowed
          FROM pg_roles r
          WHERE r.rolname IN (
            'anon',
            'authenticated',
            'service_role'
          )
        `
      : [];

  const runtimeRoles =
    await tx`
      SELECT
        rolname,
        rolsuper,
        rolbypassrls,
        rolcreatedb,
        rolcreaterole,
        rolreplication,
        rolinherit
      FROM pg_roles
      WHERE rolname =
        'gymtrack_runtime'
    `;

  const [migrationCreator] =
    await tx`
      SELECT
        current_user AS "currentUser",
        session_user AS "sessionUser",
        r.rolname,
        r.rolsuper,
        r.rolcreaterole,
        (
          ${server.version}
          / 10000
        )::int AS "serverMajor"
      FROM pg_roles r
      WHERE r.rolname =
        current_user
    `;

  const businessTableRows =
    await tx`
      SELECT
        c.relname AS name,
        n.nspname AS schema,
        pg_get_userbyid(
          c.relowner
        ) AS owner,
        c.relrowsecurity AS rls,
        c.relforcerowsecurity AS force_rls
      FROM pg_class c
      JOIN pg_namespace n
        ON n.oid =
          c.relnamespace
      WHERE
        n.nspname IN (
          'public',
          'app',
          'app_private'
        )
        AND c.relname =
          ANY(
            ${tx.array(
              businessTables,
            )}::text[]
          )
        AND c.relkind IN (
          'r',
          'p'
        )
      ORDER BY c.relname
    `;

  const invalidConstraints =
    await tx`
      SELECT conname
      FROM pg_constraint
      WHERE
        conrelid IN (
          SELECT c.oid
          FROM pg_class c
          JOIN pg_namespace n
            ON n.oid =
              c.relnamespace
          WHERE
            n.nspname = 'app'
            AND c.relname =
              ANY(
                ${tx.array(
                  businessTables,
                )}::text[]
              )
        )
        AND NOT convalidated
    `;

  const invalidIndexes =
    await tx`
      SELECT indexrelid
      FROM pg_index
      WHERE
        indrelid IN (
          SELECT c.oid
          FROM pg_class c
          JOIN pg_namespace n
            ON n.oid =
              c.relnamespace
          WHERE
            n.nspname = 'app'
            AND c.relname =
              ANY(
                ${tx.array(
                  businessTables,
                )}::text[]
              )
        )
        AND (
          NOT indisvalid
          OR NOT indisready
        )
    `;

  const businessCatalog = {
    columns:
      await tx`
        SELECT
          c.relname AS name,
          a.attnum AS position,
          a.attname AS column,
          format_type(
            a.atttypid,
            a.atttypmod
          ) AS type,
          a.attnotnull AS required,
          pg_get_expr(
            d.adbin,
            d.adrelid
          ) AS default
        FROM pg_attribute a
        JOIN pg_class c
          ON c.oid =
            a.attrelid
        JOIN pg_namespace n
          ON n.oid =
            c.relnamespace
        LEFT JOIN pg_attrdef d
          ON d.adrelid =
            a.attrelid
          AND d.adnum =
            a.attnum
        WHERE
          n.nspname = 'app'
          AND c.relname =
            ANY(
              ${tx.array(
                businessTables,
              )}::text[]
            )
          AND a.attnum > 0
          AND NOT a.attisdropped
        ORDER BY
          c.relname,
          a.attnum
      `,

    constraints:
      await tx`
        SELECT
          c.relname AS name,
          p.conname AS constraint_name,
          pg_get_constraintdef(
            p.oid
          ) AS definition
        FROM pg_constraint p
        JOIN pg_class c
          ON c.oid =
            p.conrelid
        JOIN pg_namespace n
          ON n.oid =
            c.relnamespace
        WHERE
          n.nspname = 'app'
          AND c.relname =
            ANY(
              ${tx.array(
                businessTables,
              )}::text[]
            )
        ORDER BY
          c.relname,
          p.conname
      `,

    indexes:
      await tx`
        SELECT
          c.relname AS name,
          i.relname AS index_name,
          pg_get_indexdef(
            p.indexrelid
          ) AS definition
        FROM pg_index p
        JOIN pg_class c
          ON c.oid =
            p.indrelid
        JOIN pg_class i
          ON i.oid =
            p.indexrelid
        JOIN pg_namespace n
          ON n.oid =
            c.relnamespace
        WHERE
          n.nspname = 'app'
          AND c.relname =
            ANY(
              ${tx.array(
                businessTables,
              )}::text[]
            )
        ORDER BY
          c.relname,
          i.relname
      `,
  };

  const extras = {};

  if (
    runtimeRoles.length
  ) {
    if (
      historyVersions.includes(
        versions[4],
      )
    ) {
      const table =
        await tx`
          SELECT
            n.nspname AS schema,
            c.relname AS name,
            pg_get_userbyid(
              c.relowner
            ) AS owner,
            c.relrowsecurity AS rls,
            c.relforcerowsecurity AS force_rls
          FROM pg_class c
          JOIN pg_namespace n
            ON n.oid =
              c.relnamespace
          WHERE
            n.nspname =
              'private'
            AND c.relname =
              'platform_admins'
            AND c.relkind =
              'r'
        `;

      const [privileges] =
        await tx`
          SELECT
            has_schema_privilege(
              'gymtrack_runtime',
              'private',
              'USAGE'
            ) AS private_usage,

            has_schema_privilege(
              'gymtrack_runtime',
              'private',
              'CREATE'
            ) AS private_create,

            has_table_privilege(
              'gymtrack_runtime',
              'private.platform_admins',
              'SELECT'
            ) AS table_select,

            has_table_privilege(
              'gymtrack_runtime',
              'private.platform_admins',
              'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
            ) AS table_writes
        `;

      const broadGrants =
        await tx`
          SELECT
            a.privilege_type
          FROM pg_class c
          JOIN pg_namespace n
            ON n.oid =
              c.relnamespace
          CROSS JOIN LATERAL
            aclexplode(
              COALESCE(
                c.relacl,
                acldefault(
                  'r',
                  c.relowner
                )
              )
            ) a
          WHERE
            n.nspname =
              'private'
            AND c.relname =
              'platform_admins'
            AND (
              a.grantee = 0
              OR a.grantee IN (
                SELECT oid
                FROM pg_roles
                WHERE rolname IN (
                  'anon',
                  'authenticated',
                  'service_role'
                )
              )
            )
        `;

      const schemaBroadGrants =
        await tx`
          SELECT
            a.privilege_type
          FROM pg_namespace n
          CROSS JOIN LATERAL
            aclexplode(
              COALESCE(
                n.nspacl,
                acldefault(
                  'n',
                  n.nspowner
                )
              )
            ) a
          WHERE
            n.nspname =
              'private'
            AND (
              a.grantee = 0
              OR a.grantee IN (
                SELECT oid
                FROM pg_roles
                WHERE rolname IN (
                  'anon',
                  'authenticated',
                  'service_role'
                )
              )
            )
        `;

      const columns =
        await tx`
          SELECT
            a.attname AS name,
            format_type(
              a.atttypid,
              a.atttypmod
            ) AS type,
            a.attnotnull AS required
          FROM pg_attribute a
          JOIN pg_class c
            ON c.oid =
              a.attrelid
          JOIN pg_namespace n
            ON n.oid =
              c.relnamespace
          WHERE
            n.nspname =
              'private'
            AND c.relname =
              'platform_admins'
            AND a.attnum > 0
            AND NOT a.attisdropped
          ORDER BY a.attnum
        `;

      const constraints =
        await tx`
          SELECT
            p.conname
          FROM pg_constraint p
          JOIN pg_class c
            ON c.oid =
              p.conrelid
          JOIN pg_namespace n
            ON n.oid =
              c.relnamespace
          WHERE
            n.nspname =
              'private'
            AND c.relname =
              'platform_admins'
          ORDER BY p.conname
        `;

      const updateColumns =
        async relation =>
          tx`
            SELECT
              a.attname
            FROM pg_attribute a
            WHERE
              a.attrelid =
                ${relation}::regclass
              AND a.attnum > 0
              AND NOT a.attisdropped
              AND has_column_privilege(
                'gymtrack_runtime',
                a.attrelid,
                a.attname,
                'UPDATE'
              )
            ORDER BY a.attname
          `;

      const organizationUpdateColumns =
        await updateColumns(
          'app.organizations',
        );

      const siteUpdateColumns =
        await updateColumns(
          'app.sites',
        );

      const [businessWrites] =
        await tx`
          SELECT
            has_table_privilege(
              'gymtrack_runtime',
              'app.organizations',
              'INSERT'
            ) AS organization_insert,

            has_table_privilege(
              'gymtrack_runtime',
              'app.sites',
              'INSERT'
            ) AS site_insert,

            has_table_privilege(
              'gymtrack_runtime',
              'app.organizations',
              'DELETE'
            ) AS organization_delete,

            has_table_privilege(
              'gymtrack_runtime',
              'app.sites',
              'DELETE'
            ) AS site_delete
        `;

      extras.adminCatalog = {
        table,

        privateUsage:
          privileges.private_usage,

        privateCreate:
          privileges.private_create,

        tableSelect:
          privileges.table_select,

        tableWrites:
          privileges.table_writes,

        columns:
          columns.map(
            row => [
              row.name,
              row.type,
              row.required,
            ],
          ),

        constraints:
          constraints.map(
            row =>
              row.conname,
          ),

        organizationUpdateColumns:
          organizationUpdateColumns
            .map(
              row =>
                row.attname,
            ),

        siteUpdateColumns:
          siteUpdateColumns.map(
            row =>
              row.attname,
          ),

        organizationInsert:
          businessWrites
            .organization_insert,

        siteInsert:
          businessWrites
            .site_insert,

        organizationDelete:
          businessWrites
            .organization_delete,

        siteDelete:
          businessWrites
            .site_delete,

        broadGrants,

        schemaBroadGrants,
      };
    }

    extras.roleMemberships =
      await tx`
        SELECT
          granted.rolname AS role,
          member.rolname AS member,
          grantor.rolname AS grantor,
          (
            to_jsonb(m)
              ->>'admin_option'
          )::boolean AS admin_option,
          (
            to_jsonb(m)
              ->>'inherit_option'
          )::boolean AS inherit_option,
          (
            to_jsonb(m)
              ->>'set_option'
          )::boolean AS set_option
        FROM pg_auth_members m
        JOIN pg_roles granted
          ON granted.oid =
            m.roleid
        JOIN pg_roles member
          ON member.oid =
            m.member
        JOIN pg_roles grantor
          ON grantor.oid =
            m.grantor
        WHERE
          granted.rolname =
            'gymtrack_runtime'
          OR member.rolname =
            'gymtrack_runtime'
        ORDER BY
          granted.rolname,
          member.rolname,
          grantor.rolname
      `;

    const [schemaPrivileges] =
      await tx`
        SELECT
          has_schema_privilege(
            'gymtrack_runtime',
            'app',
            'USAGE'
          ) AS usage,

          has_schema_privilege(
            'gymtrack_runtime',
            'app',
            'CREATE'
          ) AS create,

          has_schema_privilege(
            'gymtrack_runtime',
            'app_private',
            'USAGE'
          ) AS private_usage,

          has_schema_privilege(
            'gymtrack_runtime',
            'app_private',
            'CREATE'
          ) AS private_create
      `;

    extras.runtimeSchemaUsage =
      schemaPrivileges.usage;

    extras.runtimeSchemaCreate =
      schemaPrivileges.create;

    extras.runtimePrivateUsage =
      schemaPrivileges.private_usage;

    extras.runtimePrivateCreate =
      schemaPrivileges.private_create;

    const writePrivileges =
      tablePrivileges.replace(
        'SELECT,',
        '',
      );

    extras.runtimeGrants =
      await tx`
        SELECT
          c.relname AS name,

          has_table_privilege(
            'gymtrack_runtime',
            c.oid,
            'SELECT'
          ) AS select,

          (
            has_table_privilege(
              'gymtrack_runtime',
              c.oid,
              ${writePrivileges}
            )
            OR has_any_column_privilege(
              'gymtrack_runtime',
              c.oid,
              'INSERT,UPDATE,REFERENCES'
            )
          ) AS writes

        FROM pg_class c
        JOIN pg_namespace n
          ON n.oid =
            c.relnamespace

        WHERE
          n.nspname = 'app'
          AND c.relname =
            ANY(
              ${tx.array(
                businessTables,
              )}::text[]
            )

        ORDER BY c.relname
      `;

    extras.extraRuntimeGrants =
      await tx`
        SELECT
          c.relname
        FROM pg_class c
        JOIN pg_namespace n
          ON n.oid =
            c.relnamespace
        WHERE
          n.nspname IN (
            'app',
            'app_private'
          )
          AND c.relkind IN (
            'r',
            'p',
            'S',
            'v',
            'm'
          )
          AND c.relname <>
            ALL(
              ${tx.array(
                businessTables,
              )}::text[]
            )
          AND CASE
            WHEN c.relkind =
              'S'
            THEN
              has_sequence_privilege(
                'gymtrack_runtime',
                c.oid,
                'USAGE,SELECT,UPDATE'
              )
            ELSE
              has_table_privilege(
                'gymtrack_runtime',
                c.oid,
                ${tablePrivileges}
              )
          END

        UNION ALL

        SELECT
          p.proname
        FROM pg_proc p
        JOIN pg_namespace n
          ON n.oid =
            p.pronamespace
        WHERE
          n.nspname IN (
            'app',
            'app_private'
          )
          AND has_function_privilege(
            'gymtrack_runtime',
            p.oid,
            'EXECUTE'
          )
      `;

    extras.broadBusinessGrants =
      await tx`
        SELECT
          c.relname,
          a.privilege_type
        FROM pg_class c
        JOIN pg_namespace n
          ON n.oid =
            c.relnamespace
        CROSS JOIN LATERAL
          aclexplode(
            COALESCE(
              c.relacl,
              acldefault(
                'r',
                c.relowner
              )
            )
          ) a
        WHERE
          n.nspname = 'app'
          AND c.relname =
            ANY(
              ${tx.array(
                businessTables,
              )}::text[]
            )
          AND (
            a.grantee = 0
            OR a.grantee IN (
              SELECT oid
              FROM pg_roles
              WHERE rolname IN (
                'anon',
                'authenticated',
                'service_role'
              )
            )
          )

        UNION ALL

        SELECT
          c.relname,
          a.privilege_type
        FROM pg_attribute at
        JOIN pg_class c
          ON c.oid =
            at.attrelid
        JOIN pg_namespace n
          ON n.oid =
            c.relnamespace
        CROSS JOIN LATERAL
          aclexplode(
            at.attacl
          ) a
        WHERE
          n.nspname = 'app'
          AND c.relname =
            ANY(
              ${tx.array(
                businessTables,
              )}::text[]
            )
          AND (
            a.grantee = 0
            OR a.grantee IN (
              SELECT oid
              FROM pg_roles
              WHERE rolname IN (
                'anon',
                'authenticated',
                'service_role'
              )
            )
          )
      `;

    extras.businessEffectiveGrants =
      await tx`
        SELECT
          r.rolname,
          c.relname AS name,
          (
            has_table_privilege(
              r.oid,
              c.oid,
              ${tablePrivileges}
            )
            OR has_any_column_privilege(
              r.oid,
              c.oid,
              'SELECT,INSERT,UPDATE,REFERENCES'
            )
          ) AS allowed
        FROM pg_roles r
        CROSS JOIN pg_class c
        JOIN pg_namespace n
          ON n.oid =
            c.relnamespace
        WHERE
          r.rolname IN (
            'anon',
            'authenticated',
            'service_role'
          )
          AND n.nspname =
            'app'
          AND c.relname =
            ANY(
              ${tx.array(
                businessTables,
              )}::text[]
            )
        ORDER BY
          r.rolname,
          c.relname
      `;

    extras.privateGrants =
      await tx`
        SELECT
          a.privilege_type
        FROM pg_namespace n
        CROSS JOIN LATERAL
          aclexplode(
            COALESCE(
              n.nspacl,
              acldefault(
                'n',
                n.nspowner
              )
            )
          ) a
        WHERE
          n.nspname =
            'app_private'
          AND (
            a.grantee = 0
            OR a.grantee IN (
              SELECT oid
              FROM pg_roles
              WHERE rolname IN (
                'anon',
                'authenticated',
                'service_role',
                'gymtrack_runtime'
              )
            )
          )
      `;

    // Per-role/database PostgREST overrides
    // must not expose either schema.
    extras.dataApiExposure =
      await tx`
        SELECT config
        FROM pg_db_role_setting s,
          unnest(
            s.setconfig
          ) config
        WHERE
          config LIKE
            'pgrst.db_schemas=%'
          AND EXISTS (
            SELECT 1
            FROM unnest(
              string_to_array(
                split_part(
                  config,
                  '=',
                  2
                ),
                ','
              )
            ) name
            WHERE trim(name) IN (
              'app',
              'app_private',
              'private'
            )
          )
      `;
  }

  const privateTables =
    await tx`
      SELECT
        c.relname AS name,
        pg_get_userbyid(
          c.relowner
        ) AS owner,
        c.relrowsecurity AS rls,
        c.relforcerowsecurity AS force_rls
      FROM pg_class c
      JOIN pg_namespace n
        ON n.oid =
          c.relnamespace
      WHERE
        n.nspname =
          'private'
        AND c.relname IN (
          'audit_events',
          'platform_admins',
          'staff_invitations'
        )
        AND c.relkind =
          'r'
      ORDER BY c.relname
    `;

  return {
    history,
    tables,
    privateSchema:
      schema.present,
    policies,
    broadGrants,
    effectiveGrants,
    businessTables:
      businessTableRows,
    invalidConstraints,
    invalidIndexes,
    runtimeRoles,
    migrationCreator,
    businessCatalog,
    privateTables,
    ...extras,
  };
}

async function inspect() {
  const require =
    createRequire(
      new URL(
        '../../apps/api/package.json',
        import.meta.url,
      ),
    );

  const postgres =
    require(
      'postgres',
    );

  const sql =
    postgres(
      process.env
        .MIGRATION_DATABASE_URL,
      {
        ssl: 'require',
        prepare: false,
        max: 1,
        connect_timeout: 15,
        idle_timeout: 5,
        onnotice: () => {},
      },
    );

  try {
    return await sql.begin(
      'read only',
      inspectCatalog,
    );
  } finally {
    await sql.end({
      timeout: 5,
    });
  }
}

if (
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(
      resolve(
        process.argv[1],
      ),
    ).href
) {
  try {
    verifyLocalMigrations();

    const contract =
      migrationCreatorContracts
        .dev;

    assert.ok(
      contract.verified,
      'DEV creator contract unverified',
    );

    verifyMigrationTarget(
      'dev',
    );

    const proof =
      verifySnapshot(
        process.argv[2],
        await inspect(),
      );

    process.stdout.write(
      `DEV catalog verification: ${JSON.stringify(
        proof,
      )}\n`,
    );
  } catch (error) {
    if (
      error?.message ===
      'DEV creator contract unverified'
    ) {
      process.stderr.write(
        'DEV creator contract unverified; schema writes are blocked until authorized read-only identity, role attributes, PostgreSQL version, and bootstrap grantor evidence are recorded.\n',
      );
    } else {
      process.stderr.write(
        'DEV migration/catalog verification failed; no credential details logged. Inspect DEV read-only before proceeding.\n',
      );
    }

    process.exitCode = 1;
  }
}