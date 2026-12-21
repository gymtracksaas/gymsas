import { ConfigService } from '@nestjs/config';

import { DatabaseService } from '../../src/database/database.service.js';
import type { CustomerPostgresHarness } from '../support/customer-postgres-harness.js';

export function perfAnchor(): Date {
  const anchor = new Date(process.env.GYMTRACK_PERF_ANCHOR ?? new Date().toISOString());
  if (Number.isNaN(anchor.getTime())) throw new Error('GYMTRACK_PERF_ANCHOR must be an ISO instant');
  return anchor;
}

export function positive(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

export function runtimeDatabase(harness: CustomerPostgresHarness): DatabaseService {
  return new DatabaseService(new ConfigService({
    DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}?max=1`,
  }));
}
