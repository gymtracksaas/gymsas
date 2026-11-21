import { rmSync } from 'node:fs';
import {
  connectPostgres,
  provisionCustomerDatabase,
  startDisposableCluster,
  stopDisposableCluster,
  TEMPLATE_DATABASE_NAME,
  type DisposableCluster,
} from './customer-postgres-harness.js';

let cluster: DisposableCluster | undefined;

function dispose(clusterToStop: DisposableCluster): void {
  try {
    stopDisposableCluster(clusterToStop);
  } finally {
    rmSync(clusterToStop.directory, { recursive: true, force: true });
  }
}

async function createTemplateDatabase(port: number): Promise<void> {
  const superuser = connectPostgres(port, 'postgres');
  try {
    await superuser.unsafe(`CREATE DATABASE "${TEMPLATE_DATABASE_NAME}"`);
  } finally {
    await superuser.end();
  }

  const template = connectPostgres(port, TEMPLATE_DATABASE_NAME);
  try {
    await provisionCustomerDatabase(template);
  } finally {
    await template.end();
  }
}

export async function setup(): Promise<void> {
  const started = await startDisposableCluster('gymtrack-template-pg-');
  try {
    await createTemplateDatabase(started.port);
  } catch (error) {
    dispose(started);
    throw error;
  }
  cluster = started;
  process.env.GYMTRACK_TEMPLATE_PG_PORT = String(started.port);
  process.env.GYMTRACK_TEMPLATE_PG_DATABASE = TEMPLATE_DATABASE_NAME;
}

export async function teardown(): Promise<void> {
  const started = cluster;
  cluster = undefined;
  delete process.env.GYMTRACK_TEMPLATE_PG_PORT;
  delete process.env.GYMTRACK_TEMPLATE_PG_DATABASE;
  if (!started) return;
  dispose(started);
}
