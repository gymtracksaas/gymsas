import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import * as schema from './schema/index.js';

export type DatabaseReadiness = {
  connection: 'available';
  runtimeRoleMatchesSessionUser: boolean;
  runtimeRoleBypassesRls: boolean;
  organizationsRlsActive: boolean;
  runtimeRoleIsExpected: boolean;
  runtimeRoleIsSuperuser: boolean;
  runtimeRoleOwnsBusinessTables: boolean;
  businessTablesRlsActive: boolean;
};

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly client: ReturnType<typeof postgres>;

  readonly db: ReturnType<typeof drizzle>;

  constructor(private readonly configService: ConfigService) {
    const databaseUrl =
      this.configService.getOrThrow<string>('DATABASE_URL');

    this.client = postgres(databaseUrl, {
      prepare: false,
    });

    this.db = drizzle(this.client, {
      schema,
    });
  }

  /**
   * Read-only authenticated DB transaction.
   *
   * The authenticated Supabase user id is injected into PostgreSQL
   * as a transaction-local setting. Existing RLS policies use this
   * value to determine tenant access.
   */
  async withIdentity<T>(
    authUserId: string,
    work: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(
      async (tx) => {
        await tx.execute(
          sql`
            SELECT set_config(
              'gymtrack.auth_user_id',
              ${authUserId},
              true
            )
          `,
        );

        return work(tx);
      },
      {
        accessMode: 'read only',
      },
    );
  }

  /**
   * Read/write authenticated DB transaction.
   *
   * Only use this for operations that are explicitly permitted
   * by PostgreSQL grants + RLS.
   */
  async withIdentityWrite<T>(
    authUserId: string,
    work: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`
          SELECT set_config(
            'gymtrack.auth_user_id',
            ${authUserId},
            true
          )
        `,
      );

      return work(tx);
    });
  }

  async ping(): Promise<boolean> {
    const result = await this.client`
      SELECT 1 AS connected
    `;

    return result[0]?.connected === 1;
  }

  async checkReadiness(): Promise<DatabaseReadiness> {
    const result = await this.client`
      SELECT
        current_user,
        session_user,
        r.rolsuper,
        r.rolbypassrls,

        row_security_active(
          'app.organizations'::regclass
        ) AS organizations_rls,

        (
          SELECT
            count(*) = 4
            AND bool_and(
              c.relrowsecurity
              AND c.relforcerowsecurity
              AND row_security_active(c.oid)
            )
          FROM pg_class c
          JOIN pg_namespace n
            ON n.oid = c.relnamespace
          WHERE
            n.nspname = 'app'
            AND c.relname IN (
              'organizations',
              'sites',
              'staff_memberships',
              'site_assignments'
            )
            AND c.relkind IN ('r', 'p')
        ) AS business_rls,

        EXISTS (
          SELECT 1
          FROM pg_class c
          JOIN pg_namespace n
            ON n.oid = c.relnamespace
          WHERE
            n.nspname = 'app'
            AND c.relname IN (
              'organizations',
              'sites',
              'staff_memberships',
              'site_assignments'
            )
            AND pg_has_role(
              current_user,
              c.relowner,
              'MEMBER'
            )
        ) AS owns_business_tables

      FROM pg_roles r

      WHERE r.rolname = current_user
    `;

    const role = result[0];

    if (!role) {
      throw new Error(
        'Database readiness query returned no role',
      );
    }

    return {
      connection: 'available',

      runtimeRoleMatchesSessionUser:
        role.current_user === role.session_user,

      runtimeRoleIsExpected:
        role.current_user === 'gymtrack_runtime' &&
        role.session_user === 'gymtrack_runtime',

      runtimeRoleIsSuperuser:
        role.rolsuper !== false,

      runtimeRoleBypassesRls:
        role.rolbypassrls !== false,

      runtimeRoleOwnsBusinessTables:
        role.owns_business_tables !== false,

      organizationsRlsActive:
        role.organizations_rls === true,

      businessTablesRlsActive:
        role.business_rls === true,
    };
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.end();
  }
}

export type DatabaseTransaction = Parameters<
  Parameters<DatabaseService['db']['transaction']>[0]
>[0];