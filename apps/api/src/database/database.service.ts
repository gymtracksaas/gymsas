import {
  Injectable,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema/organizations.schema.js';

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

  async ping(): Promise<boolean> {
    const result = await this.client`
      SELECT 1 AS connected
    `;

    return result[0]?.connected === 1;
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.end();
  }
}
