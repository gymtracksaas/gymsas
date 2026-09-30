import {
  Injectable,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema/index.js';

export type DatabaseReadiness = {
  connection: 'available';
  runtimeRoleMatchesSessionUser: boolean;
  runtimeRoleBypassesRls: boolean;
  organizationsRlsActive: boolean;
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

    this.db = drizzle(this.client, { schema });
  }

  async checkReadiness(): Promise<DatabaseReadiness> {
    // TODO(dev-activation): BEFORE applying
    // supabase/migrations/20260930120000_auth_access_foundation.sql to DEV,
    // atomically update this readiness probe from
    // app_private.organizations to app.organizations (or to the agreed
    // connectivity-only readiness design). The migration has NOT been
    // applied yet, so the pre-migration reference is intentionally kept
    // until activation day.
    const result = await this.client`
      SELECT
        current_user AS current_user,
        session_user AS session_user,
        COALESCE((SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user), true) AS bypasses_rls,
        row_security_active('app_private.organizations'::regclass) AS row_security_active
    `;

    const role = result[0];
    if (!role) {
      throw new Error('Database readiness query returned no role');
    }

    return {
      connection: 'available',
      runtimeRoleMatchesSessionUser: role.current_user === role.session_user,
      runtimeRoleBypassesRls: role.bypasses_rls !== false,
      organizationsRlsActive: role.row_security_active === true,
    };
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.end();
  }
}
