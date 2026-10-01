import {
  Injectable,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql, type SQL } from 'drizzle-orm';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema/organizations.schema.js';

export type DatabaseTransaction = PgTransaction<any, any, any> & {
  execute: <T = Record<string, unknown>>(query: SQL) => Promise<T[]>;
};

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly client: ReturnType<typeof postgres>;

  readonly db: ReturnType<typeof drizzle>;

  constructor(
    private readonly configService: ConfigService,
  ) {
    const databaseUrl =
      this.configService.getOrThrow<string>('DATABASE_URL');

    this.client = postgres(databaseUrl, {
      prepare: false,
    });

    this.db = drizzle(this.client, {
      schema,
    });
  }

  async ping(): Promise<boolean> {
    const result = await this.client`
      SELECT 1 AS connected
    `;

    return result[0]?.connected === 1;
  }

  async checkReadiness(): Promise<{
    connection: 'available';
    runtimeRoleMatchesSessionUser: boolean;
    runtimeRoleIsExpected: boolean;
    runtimeRoleIsSuperuser: boolean;
    runtimeRoleBypassesRls: boolean;
    runtimeRoleOwnsBusinessTables: boolean;
    organizationsRlsActive: boolean;
    businessTablesRlsActive: boolean;
  }> {
    const [row] = await this.db.execute(sql`
      SELECT
        current_user AS current_user,
        session_user AS session_user,
        EXISTS (
          SELECT 1
          FROM pg_roles
          WHERE rolname = current_user
            AND rolsuper
        ) AS runtime_role_is_superuser,
        EXISTS (
          SELECT 1
          FROM pg_roles
          WHERE rolname = current_user
            AND rolbypassrls
        ) AS runtime_role_bypasses_rls,
        EXISTS (
          SELECT 1
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'app'
            AND c.relname IN ('organizations', 'sites', 'staff_memberships', 'site_assignments')
            AND pg_get_userbyid(c.relowner) = current_user
        ) AS runtime_role_owns_business_tables,
        EXISTS (
          SELECT 1
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'app'
            AND c.relname = 'organizations'
            AND c.relrowsecurity
        ) AS organizations_rls_active,
        (
          SELECT bool_and(c.relrowsecurity)
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'app'
            AND c.relname IN ('organizations', 'sites', 'staff_memberships', 'site_assignments')
        ) AS business_tables_rls_active
    `) as Array<{
      current_user: string;
      session_user: string;
      runtime_role_is_superuser: boolean;
      runtime_role_bypasses_rls: boolean;
      runtime_role_owns_business_tables: boolean;
      organizations_rls_active: boolean;
      business_tables_rls_active: boolean;
    }>;

    const currentUser = String(row?.current_user ?? '');
    const sessionUser = String(row?.session_user ?? '');

    return {
      connection: 'available',
      runtimeRoleMatchesSessionUser: currentUser === sessionUser,
      runtimeRoleIsExpected: currentUser === 'gymtrack_runtime',
      runtimeRoleIsSuperuser: row?.runtime_role_is_superuser === true,
      runtimeRoleBypassesRls: row?.runtime_role_bypasses_rls === true,
      runtimeRoleOwnsBusinessTables: row?.runtime_role_owns_business_tables === true,
      organizationsRlsActive: row?.organizations_rls_active === true,
      businessTablesRlsActive: row?.business_tables_rls_active === true,
    };
  }

  async withIdentity<T>(
    userId: string,
    work: (tx: DatabaseTransaction) => Promise<T> | T,
  ): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('gymtrack.auth_user_id', ${userId}, true)`);
      return await work(tx as DatabaseTransaction);
    });
  }

  async withIdentityWrite<T>(
    userId: string,
    work: (tx: DatabaseTransaction) => Promise<T> | T,
  ): Promise<T> {
    return this.withIdentity(userId, work);
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.end();
  }
}
