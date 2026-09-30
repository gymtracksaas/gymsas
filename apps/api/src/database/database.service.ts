import {
  Injectable,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema/organizations.schema.js';

export type DatabaseReadiness = {
  connection: 'available';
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
    await this.client`SELECT 1`;

    return {
      connection: 'available',
    };
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.end();
  }
}
