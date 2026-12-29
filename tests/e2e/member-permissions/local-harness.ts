import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { LOCAL_ADMIN_KEY, LOCAL_AUTH_URL, LOCAL_PUBLISHABLE_KEY, startLocalAuthServer, type LocalAuthServer } from './local-auth-server.ts';
import { closeSessionsSql, openSessionSql, sessionPlatformFixture } from '../../../scripts/db/session-platform-fixture.ts';
import { LOCAL_MAIL_KEY, startLocalMailServer, type LocalMailServer } from './local-mail-server.ts';

import { grantablePermissionKeys } from '../../../apps/api/src/authorization/permission-catalog.ts';
import { implementedActions } from '../../../apps/api/src/authorization/implemented-actions.ts';

export const LOCAL_API_PORT = Number(process.env.GYMTRACK_E2E_API_PORT || 5601);
export const LOCAL_API_URL = `http://127.0.0.1:${LOCAL_API_PORT}`;
export const LOCAL_WEB_PORT = Number(process.env.GYMTRACK_E2E_WEB_PORT || 5600);
export const LOCAL_WEB_URL = `http://127.0.0.1:${LOCAL_WEB_PORT}`;
const traceEnvironment: Record<string, string> = process.env.GYMTRACK_PERF_JOURNEY === '1'
  ? { GYMTRACK_TRACE_SIGNING_KEY: randomBytes(32).toString('hex'), E2E_ENVIRONMENT: 'isolated' }
  : {};
const APP_ROOT = process.env.GYMTRACK_E2E_APP_ROOT || process.cwd();
export const TRACE_PROXY_HEADER_ENABLED = Boolean(traceEnvironment.GYMTRACK_TRACE_SIGNING_KEY)
  || (process.env.GYMTRACK_TRACE_SIGNING_KEY?.trim().length ?? 0) >= 32;
export const SERVER_TIMINGS_ENABLED = Boolean(traceEnvironment.GYMTRACK_TRACE_SIGNING_KEY);
const serverTimingListeners = new Set<(record: Record<string, unknown>) => void>();

export function observeServerTimings(listener: (record: Record<string, unknown>) => void): () => void {
  serverTimingListeners.add(listener);
  return () => {
    serverTimingListeners.delete(listener);
  };
}

function notifyServerTiming(line: string): void {
  if (serverTimingListeners.size === 0) return;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return;
  }
  if (!record || typeof record !== 'object') return;
  for (const listener of serverTimingListeners) {
    try {
      listener(record as Record<string, unknown>);
    } catch {
      serverTimingListeners.delete(listener);
    }
  }
}

function lifecycle(event: Record<string, unknown>, artifactRoot = process.env.E2E_ARTIFACT_ROOT): void {
  if (!artifactRoot) return;
  const root = resolve(artifactRoot);
  mkdirSync(root, { recursive: true });
  appendFileSync(join(root, 'lifecycle.jsonl'), JSON.stringify({ at: new Date().toISOString(), worker: process.pid, ...event }) + '\n');
}

const PG_BIN = process.env.GYMTRACK_TEST_PG_BIN ?? (process.platform === 'win32'
  ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PostgreSQL', '17', 'bin')
  : '/usr/lib/postgresql/17/bin');

export function pgProgram(name: string): string {
  return join(PG_BIN, process.platform === 'win32' ? `${name}.exe` : name);
}

/** A cleanup step that could not complete. */
export type CleanupFailure = { label: string; error: unknown };

/** An error that may carry the cleanup failures collected beside it. */
export type ErrorWithCleanupFailures = Error & { cleanupFailures?: CleanupFailure[] };

export class OwnedResources {
  private readonly record?: typeof lifecycle;
  private readonly steps: {
    id: string;
    label: string;
    event: 'cleanup' | 'cleanup-probe';
    run: () => void | Promise<void>;
  }[] = [];
  private cleaned = false;

  constructor(record?: typeof lifecycle) {
    this.record = record;
  }

  own(label: string, run: () => void | Promise<void>, probe = false): void {
    const id = randomUUID();
    const event = this.record && !probe ? 'cleanup' : 'cleanup-probe';
    this.steps.push({ label, id, event, run });
    if (event === 'cleanup') this.record?.({ event: 'acquire', resource: label, id });
  }

  async clean(): Promise<CleanupFailure[]> {
    if (this.cleaned) return [];
    this.cleaned = true;
    const failures: CleanupFailure[] = [];
    const record = this.record ?? lifecycle;
    for (const step of [...this.steps].reverse()) {
      let status = 'passed';
      try {
        await step.run();
      } catch (error) {
        failures.push({ label: step.label, error });
        status = 'failed';
      }
      try {
        record({ event: step.event, resource: step.label, id: step.id, status });
      } catch (error) {
        if (step.event === 'cleanup') {
          failures.push({ label: `${step.label} lifecycle evidence`, error });
        } else {
          process.stderr.write('Could not save lifecycle evidence; cleanup still continues.\n');
        }
      }
    }
    return failures;
  }
}

/**
 * Attach cleanup failures to the original error without replacing it.
 *
 * Nested cleanup keeps both sets: an inner failure recorded on the error is
 * preserved when an outer cleanup failure is attached afterwards.
 */
export function attachCleanupFailures<T extends Error>(
  error: T,
  failures: CleanupFailure[],
): T {
  if (failures.length > 0) {
    const existing = (error as ErrorWithCleanupFailures).cleanupFailures ?? [];
    Object.defineProperty(error, 'cleanupFailures', {
      value: [...existing, ...failures],
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  return error;
}

function describeFailures(failures: CleanupFailure[]): string {
  return failures
    .map((failure) =>
      `${failure.label}: ${
        failure.error instanceof Error
          ? failure.error.message
          : String(failure.error)
      }`,
    )
    .join('; ');
}

/** Report cleanup failures when there is no earlier error to preserve. */
function cleanupError(label: string, failures: CleanupFailure[]): ErrorWithCleanupFailures {
  const error = new Error(
    `${label} cleanup did not complete: ${describeFailures(failures)}`,
  ) as ErrorWithCleanupFailures;
  error.cleanupFailures = failures;
  return error;
}

export type MemberFixture = {
  /** Auth user id, which is also the JWT subject. */
  userId: string;
  email: string;
  organizationId: string;
  siteId: string;
  /** Catalogue keys stored on the custom role. */
  storedPermissions: readonly string[];
  /** A member row at the assigned site, when the role has read access. */
  memberId?: string;
  /** Whether the persona gets a site assignment. */
  assigned: boolean;
};

export const MEMBER_FIXTURES = {
  readOnly: {
    userId: '00000000-0000-4000-8000-000000000201',
    email: 'gym90-readonly@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.read'],
    memberId: '00000000-0000-4000-8000-000000000050',
    assigned: true,
  },
  createAndRead: {
    userId: '00000000-0000-4000-8000-000000000202',
    email: 'gym90-createread@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.read', 'members.create'],
    memberId: '00000000-0000-4000-8000-000000000050',
    assigned: true,
  },
  updateAndRead: {
    userId: '00000000-0000-4000-8000-000000000203',
    email: 'gym90-updateread@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.read', 'members.update'],
    memberId: '00000000-0000-4000-8000-000000000050',
    assigned: true,
  },
  combined: {
    userId: '00000000-0000-4000-8000-000000000204',
    email: 'gym90-combined@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.read', 'members.create', 'members.update'],
    memberId: '00000000-0000-4000-8000-000000000050',
    assigned: true,
  },
  writeOnly: {
    userId: '00000000-0000-4000-8000-000000000205',
    email: 'gym90-writeonly@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.create'],
    assigned: true,
  },
  zeroSites: {
    userId: '00000000-0000-4000-8000-000000000206',
    email: 'gym90-zerosites@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.read', 'members.create', 'members.update'],
    assigned: false,
  },
  suspended: {
    userId: '00000000-0000-4000-8000-000000000207',
    email: 'gym90-suspended@example.test',
    organizationId: '00000000-0000-4000-8000-000000000003',
    siteId: '00000000-0000-4000-8000-000000000023',
    storedPermissions: ['members.read', 'members.create', 'members.update'],
    memberId: '00000000-0000-4000-8000-000000000053',
    assigned: true,
  },
} as const satisfies Record<string, MemberFixture>;

export type MemberFixtureName = keyof typeof MEMBER_FIXTURES;

export const DEFAULT_ACTIVATED_ACTIONS: readonly string[] = Object.freeze(
  grantablePermissionKeys.filter((key) => implementedActions.includes(key)),
);

export type JourneyOrganization = {
  id: string;
  name: string;
};

export type JourneySite = {
  id: string;
  name: string;
  organizationId: string;
};

export const JOURNEY_ORGANIZATIONS = {
  primary: { id: '00000000-0000-4000-8000-000000000011', name: 'Journey Atlas Primary' },
  secondary: { id: '00000000-0000-4000-8000-000000000012', name: 'Journey Atlas Secondary' },
  suspended: { id: '00000000-0000-4000-8000-000000000013', name: 'Journey Atlas Suspended' },
} as const satisfies Record<string, JourneyOrganization>;

export const JOURNEY_SITES = {
  primary: {
    id: '00000000-0000-4000-8000-000000000031',
    name: 'Journey Primary One',
    organizationId: JOURNEY_ORGANIZATIONS.primary.id,
  },
  secondary: {
    id: '00000000-0000-4000-8000-000000000032',
    name: 'Journey Primary Two',
    organizationId: JOURNEY_ORGANIZATIONS.primary.id,
  },
  foreign: {
    id: '00000000-0000-4000-8000-000000000033',
    name: 'Journey Foreign One',
    organizationId: JOURNEY_ORGANIZATIONS.secondary.id,
  },
  suspended: {
    id: '00000000-0000-4000-8000-000000000034',
    name: 'Journey Suspended One',
    organizationId: JOURNEY_ORGANIZATIONS.suspended.id,
  },
} as const satisfies Record<string, JourneySite>;

export type JourneyFixture = {
  userId: string;
  email: string;
  organizationId?: string;
  organizationName?: string;
  siteId?: string;
  siteName?: string;
  staffMembershipId?: string;
  customRoleId?: string;
  memberId?: string;
  secondaryOrganizationId?: string;
  secondaryOrganizationName?: string;
  secondarySiteId?: string;
  secondarySiteName?: string;
  secondaryStaffMembershipId?: string;
  secondaryCustomRoleId?: string;
};

export const JOURNEY_FIXTURES = {
  owner: {
    userId: '00000000-0000-4000-8000-000000000210',
    email: 'journey-owner@example.test',
    organizationId: JOURNEY_ORGANIZATIONS.primary.id,
    organizationName: JOURNEY_ORGANIZATIONS.primary.name,
    siteId: JOURNEY_SITES.primary.id,
    siteName: JOURNEY_SITES.primary.name,
    staffMembershipId: '00000000-0000-4000-8000-000000000420',
  },
  manager: {
    userId: '00000000-0000-4000-8000-000000000211',
    email: 'journey-manager@example.test',
    organizationId: JOURNEY_ORGANIZATIONS.primary.id,
    organizationName: JOURNEY_ORGANIZATIONS.primary.name,
    siteId: JOURNEY_SITES.primary.id,
    siteName: JOURNEY_SITES.primary.name,
    staffMembershipId: '00000000-0000-4000-8000-000000000421',
  },
  platformAdmin: {
    userId: '00000000-0000-4000-8000-000000000212',
    email: 'journey-admin@example.test',
  },
  multiOrganization: {
    userId: '00000000-0000-4000-8000-000000000213',
    email: 'journey-multi@example.test',
    organizationId: JOURNEY_ORGANIZATIONS.primary.id,
    organizationName: JOURNEY_ORGANIZATIONS.primary.name,
    siteId: JOURNEY_SITES.primary.id,
    siteName: JOURNEY_SITES.primary.name,
    staffMembershipId: '00000000-0000-4000-8000-000000000422',
    secondaryOrganizationId: JOURNEY_ORGANIZATIONS.secondary.id,
    secondaryOrganizationName: JOURNEY_ORGANIZATIONS.secondary.name,
    secondarySiteId: JOURNEY_SITES.foreign.id,
    secondarySiteName: JOURNEY_SITES.foreign.name,
    secondaryStaffMembershipId: '00000000-0000-4000-8000-000000000423',
  },
  multiOrganizationCashier: {
    userId: '00000000-0000-4000-8000-000000000217',
    email: 'journey-multi-cashier@example.test',
    organizationId: JOURNEY_ORGANIZATIONS.primary.id,
    organizationName: JOURNEY_ORGANIZATIONS.primary.name,
    siteId: JOURNEY_SITES.primary.id,
    siteName: JOURNEY_SITES.primary.name,
    staffMembershipId: '00000000-0000-4000-8000-000000000427',
    customRoleId: '00000000-0000-4000-8000-000000000321',
    secondaryOrganizationId: JOURNEY_ORGANIZATIONS.secondary.id,
    secondaryOrganizationName: JOURNEY_ORGANIZATIONS.secondary.name,
    secondarySiteId: JOURNEY_SITES.foreign.id,
    secondarySiteName: JOURNEY_SITES.foreign.name,
    secondaryStaffMembershipId: '00000000-0000-4000-8000-000000000428',
    secondaryCustomRoleId: '00000000-0000-4000-8000-000000000322',
  },
  scopedStaff: {
    userId: '00000000-0000-4000-8000-000000000214',
    email: 'journey-frontdesk@example.test',
    organizationId: JOURNEY_ORGANIZATIONS.primary.id,
    organizationName: JOURNEY_ORGANIZATIONS.primary.name,
    siteId: JOURNEY_SITES.primary.id,
    siteName: JOURNEY_SITES.primary.name,
    staffMembershipId: '00000000-0000-4000-8000-000000000424',
    customRoleId: '00000000-0000-4000-8000-000000000320',
    memberId: '00000000-0000-4000-8000-000000000060',
  },
  zeroSiteManager: {
    userId: '00000000-0000-4000-8000-000000000215',
    email: 'journey-zerosite@example.test',
    organizationId: JOURNEY_ORGANIZATIONS.primary.id,
    organizationName: JOURNEY_ORGANIZATIONS.primary.name,
    staffMembershipId: '00000000-0000-4000-8000-000000000425',
  },
  suspendedOwner: {
    userId: '00000000-0000-4000-8000-000000000216',
    email: 'journey-suspended-owner@example.test',
    organizationId: JOURNEY_ORGANIZATIONS.suspended.id,
    organizationName: JOURNEY_ORGANIZATIONS.suspended.name,
    siteId: JOURNEY_SITES.suspended.id,
    siteName: JOURNEY_SITES.suspended.name,
    staffMembershipId: '00000000-0000-4000-8000-000000000426',
  },
} as const satisfies Record<string, JourneyFixture>;

export type JourneyFixtureName = keyof typeof JOURNEY_FIXTURES;

export const FIXTURE_IDENTITIES: ReadonlyMap<string, string> = new Map([
  ...Object.values(MEMBER_FIXTURES).map(
    (fixture): [string, string] => [fixture.email, fixture.userId],
  ),
  ...Object.values(JOURNEY_FIXTURES).map(
    (fixture): [string, string] => [fixture.email, fixture.userId],
  ),
]);

export type LocalHarness = {
  /** The disposable database, as a superuser connection string. */
  adminDatabaseUrl: string;
  /** Run a statement as the database superuser (fixture administration only). */
  adminSql: (statement: string) => void;
  queryRows: (statement: string) => Array<Record<string, unknown>>;
  mail: LocalMailServer;
  stopApi: () => Promise<void>;
  stop: () => Promise<void>;
};

export type MemberAcceptanceHarness = {
  /** The local auth fixture, for minting a token in a direct API check. */
  auth: LocalAuthServer;
  /** The disposable database, API and web server. */
  harness: LocalHarness;
  mail: LocalMailServer;
  stop: () => Promise<void>;
};

/**
 * The points at which a resource has been acquired.
 *
 * `onStage` is a test seam: throwing from it proves the cleanup path for the
 * resources taken before that point.
 */
export type HarnessStage =
  | 'auth-started'
  | 'cluster-started'
  | 'mail-started'
  | 'before-migrations'
  | 'after-migrations'
  | 'api-started'
  | 'web-started';

export type HarnessStageContext = {
  clusterPort?: number;
  clusterDirectory?: string;
};

export type HarnessOptions = {
  withWeb?: boolean;
  webApiUrl?: string;
  templatePort?: number;
  autoArchive?: boolean;
  webApiResponseStatus?: (request: { method: string; path: string }) => number | undefined | Promise<number | undefined>;
  webApiResponseCompletion?: (response: { method: string; path: string; status: number }) => void;
  webApiRequestAborted?: (request: { method: string; path: string }) => void;
  /** Test seam invoked as each resource is acquired. */
  onStage?: (stage: HarnessStage, context: HarnessStageContext) => void;
  /**
   * Test seam replacing the cluster release, so a cleanup failure can be
   * forced without disturbing PostgreSQL itself.
   */
  stopCluster?: (directory: string) => void;
};

export async function startMemberAcceptanceHarness(
  activatedActions: readonly string[],
  options: HarnessOptions = {},
): Promise<MemberAcceptanceHarness> {
  const owned = new OwnedResources(lifecycle);
  let identityDatabase: LocalHarness | undefined;
  try {
    const identitySql = (statement: string) => {
      if (!identityDatabase) throw new Error('The disposable identity database is not ready.');
      identityDatabase.adminSql(statement);
    };
    const auth = await startLocalAuthServer(FIXTURE_IDENTITIES, ({ userId }) => {
      identitySql(`INSERT INTO auth.users(id) VALUES ('${userId}') ON CONFLICT (id) DO NOTHING`);
    }, {
      open: (userId, sessionId) => identitySql(openSessionSql(userId, sessionId)),
      close: (sessionIds) => identitySql(closeSessionsSql(sessionIds)),
    });
    owned.own('auth server', () => auth.close());
    options.onStage?.('auth-started', {});
    const harness = await startLocalMemberHarness(activatedActions, {
      ...options,
      withWeb: options.withWeb ?? true,
    });
    owned.own('member harness', () => harness.stop());
    identityDatabase = harness;
    return {
      auth,
      harness,
      mail: harness.mail,
      stop: async () => {
        const failures = await owned.clean();
        if (failures.length > 0) {
          throw cleanupError('member acceptance harness', failures);
        }
      },
    };
  } catch (error) {
    throw attachCleanupFailures(
      error instanceof Error ? error : new Error(String(error)),
      await owned.clean(),
    );
  }
}

export async function startLocalMemberHarness(
  activatedActions: readonly string[],
  options: HarnessOptions = {},
): Promise<LocalHarness> {
  const owned = new OwnedResources(lifecycle);
  try {
    const templatePort = options.templatePort;
    const standalone = templatePort === undefined;
    const cluster = standalone
      ? await startDisposableCluster(owned, options)
      : { port: templatePort, directory: undefined };
    const databaseName = standalone ? 'postgres' : cloneJourneyDatabase(cluster.port, owned);
    const adminDatabaseUrl = journeyDatabaseUrl(cluster.port, databaseName);
    const adminSql = (statement: string): void => {
      runSql(adminDatabaseUrl, statement);
    };
    const queryRows = (statement: string): Array<Record<string, unknown>> =>
      selectRows(adminDatabaseUrl, statement);

    const mail = await startLocalMailServer();
    owned.own('mail server', () => mail.close());
    options.onStage?.('mail-started', {
      clusterPort: cluster.port,
      clusterDirectory: cluster.directory,
    });

    options.onStage?.('before-migrations', {
      clusterPort: cluster.port,
      clusterDirectory: cluster.directory,
    });
    if (standalone) applyMigrations(adminDatabaseUrl);
    options.onStage?.('after-migrations', {
      clusterPort: cluster.port,
      clusterDirectory: cluster.directory,
    });
    if (standalone) seedFixtures(adminDatabaseUrl);

    const api = startApiProcess(cluster.port, databaseName, activatedActions, mail.url, options.autoArchive === true);
    owned.own('API process', () => stopOwnedChild(api));
    options.onStage?.('api-started', {
      clusterPort: cluster.port,
      clusterDirectory: cluster.directory,
    });
    await waitForServer(`${LOCAL_API_URL}/health/database`, 'API database readiness', 60_000, api);

    if (options.withWeb) {
      const proxy =
        options.webApiResponseStatus || options.webApiResponseCompletion || options.webApiRequestAborted
          ? await startWebApiProxy(options.webApiResponseStatus, options.webApiResponseCompletion, options.webApiRequestAborted)
          : undefined;
      if (proxy) owned.own('web API proxy', proxy.close);
      const web = startWebProcess(options.webApiUrl ?? proxy?.origin);
      owned.own('web process', () => stopOwnedChild(web));
      options.onStage?.('web-started', {
        clusterPort: cluster.port,
        clusterDirectory: cluster.directory,
      });
      await waitForServer(`${LOCAL_WEB_URL}/login`, 'web server', 90_000, web);
    }

    writeStartupReceipt({
      withWeb: Boolean(options.withWeb),
      ephemeralPorts: LOCAL_WEB_PORT !== 5600 || LOCAL_API_PORT !== 5601 || LOCAL_AUTH_URL !== 'http://127.0.0.1:5599',
    });

    let stopped = false;
    return {
      adminDatabaseUrl,
      adminSql,
      queryRows,
      mail,
      stopApi: () => stopOwnedChild(api),
      stop: async () => {
        if (stopped) return;
        stopped = true;
        const failures = await owned.clean();
        if (failures.length > 0) {
          throw cleanupError('member harness', failures);
        }
      },
    };
  } catch (error) {
    const failures = await owned.clean();
    throw attachCleanupFailures(
      error instanceof Error ? error : new Error(String(error)),
      failures,
    );
  }
}

type DisposableCluster = { directory: string; port: number };

const JOURNEY_TEMPLATE = 'template_gymtrack_journey';

function journeyDatabaseUrl(port: number, databaseName = 'postgres'): string {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid disposable browser PostgreSQL port.');
  return `postgresql://postgres@127.0.0.1:${port}/${databaseName}`;
}

export function journeyTemplatePort(): number | undefined {
  const port = process.env.GYMTRACK_E2E_TEMPLATE_PORT;
  return port === undefined ? undefined : Number(port);
}

function cloneJourneyDatabase(port: number, owned: OwnedResources): string {
  const name = `gymtrack_journey_${randomUUID().replaceAll('-', '')}`;
  const control = journeyDatabaseUrl(port);
  runSql(control, `CREATE DATABASE ${name} TEMPLATE ${JOURNEY_TEMPLATE}`);
  owned.own('journey database', () => runSql(control, `DROP DATABASE ${name}`));
  return name;
}

export async function startJourneyTemplate(appRoot: string, artifactRoot: string): Promise<{ port: number; stop: () => Promise<void> }> {
  const owned = new OwnedResources(event => lifecycle(event, artifactRoot));
  try {
    const { port } = await startDisposableCluster(owned);
    const control = journeyDatabaseUrl(port);
    const template = journeyDatabaseUrl(port, JOURNEY_TEMPLATE);
    runSql(control, `CREATE DATABASE ${JOURNEY_TEMPLATE} TEMPLATE template0`);
    applyMigrations(template, appRoot);
    seedFixtures(template);
    runSql(control, `ALTER DATABASE ${JOURNEY_TEMPLATE} WITH ALLOW_CONNECTIONS false IS_TEMPLATE true`);
    owned.own('template database check', () => {
      if (selectRows(control, "SELECT datname FROM pg_database WHERE datname ~ '^gymtrack_journey_'").length > 0) {
        throw new Error('Journey PostgreSQL clones remained after worker cleanup.');
      }
    });
    return {
      port,
      stop: async () => {
        const failures = await owned.clean();
        if (failures.length > 0) throw cleanupError('journey template', failures);
      },
    };
  } catch (error) {
    throw attachCleanupFailures(error instanceof Error ? error : new Error(String(error)), await owned.clean());
  }
}

function createClusterDirectory(): string {
  if (process.platform === 'linux') {
    try {
      const { bavail, bsize } = statfsSync('/dev/shm', { bigint: true });
      if (bavail * bsize >= 1_073_741_824n) {
        return mkdtempSync('/dev/shm/gymtrack-gym90-');
      }
    } catch {
      return mkdtempSync(join(tmpdir(), 'gymtrack-gym90-'));
    }
  }
  return mkdtempSync(join(tmpdir(), 'gymtrack-gym90-'));
}

async function startDisposableCluster(
  owned: OwnedResources,
  options: HarnessOptions = {},
): Promise<DisposableCluster> {
  for (const program of ['initdb', 'pg_ctl', 'psql']) {
    if (!existsSync(pgProgram(program))) {
      throw new Error(
        `PostgreSQL binaries are unavailable at ${PG_BIN}; the browser acceptance run needs a disposable cluster.`,
      );
    }
  }
  const directory = createClusterDirectory();
  owned.own('disposable cluster', () =>
    (options.stopCluster ?? stopDisposableCluster)(directory),
    options.stopCluster !== undefined,
  );
  const port = await freePort();
  execFileSync(pgProgram('initdb'), [
    '-D',
    join(directory, 'data'),
    '-U',
    'postgres',
    '-A',
    'trust',
    '--no-locale',
    '--no-sync',
    '-E',
    'UTF8',
  ], { stdio: 'ignore' });
  execFileSync(pgProgram('pg_ctl'), [
    '-D',
    join(directory, 'data'),
    '-l',
    join(directory, 'server.log'),
    '-o',
    `-h 127.0.0.1 -p ${port} -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c shared_buffers=256MB${process.platform === 'win32' ? '' : ` -k "${directory}"`}`,
    '-w',
    'start',
  ], { stdio: 'ignore' });
  options.onStage?.('cluster-started', { clusterPort: port, clusterDirectory: directory });
  return { directory, port };
}

/** How a `pg_ctl` invocation ended. */
export type PgCtlOutcome =
  | { kind: 'exited'; status: number }
  | { kind: 'failed'; error: Error };

/** Runs `pg_ctl` with the given arguments and reports how it ended. */
export type PgCtlRunner = (args: readonly string[]) => PgCtlOutcome;

/**
 * The documented `pg_ctl` exit statuses.
 *
 * `status` exits 0 when the server is running, 3 when it is not running, and
 * 4 when it could not access the data directory. Only 0 and 3 settle the
 * state of the cluster: status 4 means the cluster could not be inspected at
 * all, so the shutdown cannot be confirmed and the state stays unknown. Every
 * other status is unexpected and is treated as unknown too.
 */
const PG_CTL_RUNNING = 0;
const PG_CTL_NOT_RUNNING = 3;
const PG_CTL_NO_DATA_DIRECTORY = 4;

/** Run `pg_ctl` and report how it ended, without throwing. */
function runPgCtl(args: readonly string[]): PgCtlOutcome {
  try {
    execFileSync(pgProgram('pg_ctl'), args, { stdio: 'ignore' });
    return { kind: 'exited', status: 0 };
  } catch (error) {
    const failure = error as {
      status?: number | null;
      signal?: NodeJS.Signals | null;
      message?: string;
    };
    // A non-zero exit is a status; a missing binary, a permission problem or
    // a killed process is not, and must not be read as "stopped".
    if (typeof failure.status === 'number') {
      return { kind: 'exited', status: failure.status };
    }
    return {
      kind: 'failed',
      error: new Error(failure.message ?? String(error)),
    };
  }
}

/** The state of the cluster under a data directory. */
export type ClusterState = 'running' | 'stopped' | 'unknown';

export type ClusterInspection = {
  state: ClusterState;
  /** Why the state is unknown. */
  cause?: string;
};

/**
 * Inspect the cluster under a data directory.
 *
 * Only a documented status settles the state: 0 means running and 3 means
 * confirmed stopped. An execution failure, an inaccessible data directory or
 * any unexpected status leaves the state unknown, so nothing is removed on a
 * guess.
 */
export function inspectCluster(
  dataDirectory: string,
  run: PgCtlRunner = runPgCtl,
): ClusterInspection {
  if (!existsSync(dataDirectory)) return { state: 'stopped' };
  const outcome = run(['-D', dataDirectory, 'status']);
  if (outcome.kind === 'failed') {
    return { state: 'unknown', cause: outcome.error.message };
  }
  if (outcome.status === PG_CTL_RUNNING) return { state: 'running' };
  if (outcome.status === PG_CTL_NOT_RUNNING) {
    return { state: 'stopped' };
  }
  if (outcome.status === PG_CTL_NO_DATA_DIRECTORY) {
    return {
      state: 'unknown',
      cause: 'pg_ctl could not access the data directory (exit status 4)',
    };
  }
  return {
    state: 'unknown',
    cause: `pg_ctl status exited with ${outcome.status}`,
  };
}

/**
 * Stop the cluster and release its directory.
 *
 * The shutdown must be confirmed before the directory is removed: a cluster
 * that could not be inspected or stopped keeps its directory, and the failure
 * is reported rather than swallowed. The caller keeps releasing the other
 * resources.
 */
export function stopDisposableCluster(
  directory: string,
  run: PgCtlRunner = runPgCtl,
): void {
  const dataDirectory = join(directory, 'data');
  const before = inspectCluster(dataDirectory, run);
  if (before.state === 'unknown') {
    throw new Error(
      `The disposable cluster at ${directory} could not be inspected (${before.cause}); its directory was kept.`,
    );
  }
  if (before.state === 'running') {
    const outcome = run(['-D', dataDirectory, '-m', 'immediate', '-w', 'stop']);
    if (outcome.kind === 'failed') {
      throw new Error(
        `The disposable cluster at ${directory} could not be stopped (${outcome.error.message}); its directory was kept.`,
      );
    }
    if (outcome.status !== 0 && outcome.status !== PG_CTL_NOT_RUNNING) {
      throw new Error(
        `The disposable cluster at ${directory} did not confirm its shutdown (pg_ctl stop exited with ${outcome.status}); its directory was kept.`,
      );
    }
    const after = inspectCluster(dataDirectory, run);
    if (after.state !== 'stopped') {
      throw new Error(
        `The disposable cluster at ${directory} did not confirm its shutdown (${after.cause ?? 'it is still running'}); its directory was kept.`,
      );
    }
  }
  rmSync(directory, { recursive: true, force: true });
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 55460;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

function applyMigrations(adminDatabaseUrl: string, appRoot = APP_ROOT): void {
  const directory = join(appRoot, 'supabase', 'migrations');
  const files = readdirSync(directory)
    .filter((name) => /^\d{14}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  if (files.length === 0) throw new Error('No migrations were found to apply.');
  runSql(
    adminDatabaseUrl,
    `
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA storage; CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); ${sessionPlatformFixture}
      CREATE SCHEMA supabase_migrations;
      CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);
    `,
  );
  for (const name of files) {
    runPsql([
      adminDatabaseUrl,
      '-v',
      'ON_ERROR_STOP=1',
      '-f',
      join(directory, name),
    ]);
  }
  runSql(adminDatabaseUrl, 'ALTER ROLE gymtrack_runtime LOGIN');
}

/** Seed the synthetic organizations, sites, roles, memberships and members. */
function seedFixtures(adminDatabaseUrl: string): void {
  const statements: string[] = [
    `
      INSERT INTO app.organizations(id, name, slug, status) VALUES
        ('00000000-0000-4000-8000-000000000001', 'Gymtrack Atlas', 'gym90-atlas', 'active'),
        ('00000000-0000-4000-8000-000000000003', 'Gymtrack Suspended', 'gym90-suspended', 'suspended');
      INSERT INTO app.organization_setup_checklists(organization_id, hidden) VALUES
        ('00000000-0000-4000-8000-000000000001', true),
        ('00000000-0000-4000-8000-000000000003', true);
      INSERT INTO app.sites(id, organization_id, name) VALUES
        ('00000000-0000-4000-8000-000000000020', '00000000-0000-4000-8000-000000000001', 'Atlas One'),
        ('00000000-0000-4000-8000-000000000021', '00000000-0000-4000-8000-000000000001', 'Atlas Two'),
        ('00000000-0000-4000-8000-000000000023', '00000000-0000-4000-8000-000000000003', 'Suspended Site');
    `,
  ];

  let roleCounter = 300;
  let membershipCounter = 400;
  let assignmentCounter = 500;
  for (const fixture of Object.values(MEMBER_FIXTURES)) {
    const roleNumber = roleCounter++;
    const roleId = `00000000-0000-4000-8000-${String(roleNumber).padStart(12, '0')}`;
    statements.push(`
      INSERT INTO auth.users(id) VALUES ('${fixture.userId}');
      INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
        VALUES ('${roleId}', '${fixture.organizationId}', 'GYM-90 role ${roleNumber}', 1);
    `);
    for (const key of fixture.storedPermissions) {
      statements.push(`
        INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
          VALUES ('${roleId}', '${key}');
      `);
    }
    const membershipId = `00000000-0000-4000-8000-${String(membershipCounter++).padStart(12, '0')}`;
    statements.push(`
      INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
        VALUES ('${membershipId}', '${fixture.organizationId}', '${fixture.userId}', NULL, '${roleId}');
    `);
    if (fixture.assigned) {
      statements.push(`
        INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
          VALUES ('00000000-0000-4000-8000-${String(assignmentCounter++).padStart(12, '0')}',
                  '${fixture.organizationId}', '${membershipId}', '${fixture.siteId}');
      `);
    }
  }

  // A member row at each assigned site, so reads have something to show.
  statements.push(`
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status) VALUES
      ('00000000-0000-4000-8000-000000000050', '00000000-0000-4000-8000-000000000001',
       '00000000-0000-4000-8000-000000000020', 'Atlas', 'One', '+212600000001', 'active'),
      ('00000000-0000-4000-8000-000000000051', '00000000-0000-4000-8000-000000000001',
       '00000000-0000-4000-8000-000000000021', 'Atlas', 'Two', '+212600000002', 'active'),
      ('00000000-0000-4000-8000-000000000053', '00000000-0000-4000-8000-000000000003',
       '00000000-0000-4000-8000-000000000023', 'Suspended', 'Member', NULL, 'inactive');
  `);

  statements.push(`
    INSERT INTO app.organizations(id, name, slug, status) VALUES
      ('${JOURNEY_ORGANIZATIONS.primary.id}', 'Journey Atlas Primary', 'journey-atlas-primary', 'active'),
      ('${JOURNEY_ORGANIZATIONS.secondary.id}', 'Journey Atlas Secondary', 'journey-atlas-secondary', 'active'),
      ('${JOURNEY_ORGANIZATIONS.suspended.id}', 'Journey Atlas Suspended', 'journey-atlas-suspended', 'suspended');
    INSERT INTO app.organization_setup_checklists(organization_id, hidden) VALUES
      ('${JOURNEY_ORGANIZATIONS.primary.id}', true),
      ('${JOURNEY_ORGANIZATIONS.secondary.id}', true),
      ('${JOURNEY_ORGANIZATIONS.suspended.id}', true);
    INSERT INTO app.sites(id, organization_id, name) VALUES
      ('${JOURNEY_SITES.primary.id}', '${JOURNEY_SITES.primary.organizationId}', 'Journey Primary One'),
      ('${JOURNEY_SITES.secondary.id}', '${JOURNEY_SITES.secondary.organizationId}', 'Journey Primary Two'),
      ('${JOURNEY_SITES.foreign.id}', '${JOURNEY_SITES.foreign.organizationId}', 'Journey Foreign One'),
      ('${JOURNEY_SITES.suspended.id}', '${JOURNEY_SITES.suspended.organizationId}', 'Journey Suspended One');
  `);

  for (const fixture of Object.values(JOURNEY_FIXTURES)) {
    statements.push(`INSERT INTO auth.users(id) VALUES ('${fixture.userId}');`);
  }

  statements.push(`
    INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
      ('${JOURNEY_FIXTURES.scopedStaff.customRoleId}', '${JOURNEY_ORGANIZATIONS.primary.id}',
       'Journey Front Desk', 1),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}', '${JOURNEY_ORGANIZATIONS.primary.id}',
       'Journey Cash Desk', 1),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}', '${JOURNEY_ORGANIZATIONS.secondary.id}',
       'Journey Cash Desk', 1);
    INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
      ('${JOURNEY_FIXTURES.scopedStaff.customRoleId}', 'members.read'),
      ('${JOURNEY_FIXTURES.scopedStaff.customRoleId}', 'memberships.read'),
      ('${JOURNEY_FIXTURES.scopedStaff.customRoleId}', 'plans.read'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}', 'members.read'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}', 'members.create'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}', 'memberships.read'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}', 'memberships.create'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}', 'periods.read'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}', 'periods.generate'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}', 'plans.read'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}', 'payments.collect'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}', 'payments.summary.read'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}', 'members.read'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}', 'members.create'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}', 'memberships.read'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}', 'memberships.create'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}', 'periods.read'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}', 'periods.generate'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}', 'plans.read'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}', 'payments.collect'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}', 'payments.summary.read');
    INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
      ('${JOURNEY_FIXTURES.owner.staffMembershipId}', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.owner.userId}', 'owner', NULL),
      ('${JOURNEY_FIXTURES.manager.staffMembershipId}', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.manager.userId}', 'manager', NULL),
      ('${JOURNEY_FIXTURES.multiOrganization.staffMembershipId}', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.multiOrganization.userId}', 'manager', NULL),
      ('${JOURNEY_FIXTURES.multiOrganization.secondaryStaffMembershipId}', '${JOURNEY_ORGANIZATIONS.secondary.id}',
       '${JOURNEY_FIXTURES.multiOrganization.userId}', 'manager', NULL),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.staffMembershipId}', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.multiOrganizationCashier.userId}', NULL, '${JOURNEY_FIXTURES.multiOrganizationCashier.customRoleId}'),
      ('${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryStaffMembershipId}', '${JOURNEY_ORGANIZATIONS.secondary.id}',
       '${JOURNEY_FIXTURES.multiOrganizationCashier.userId}', NULL, '${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryCustomRoleId}'),
      ('${JOURNEY_FIXTURES.scopedStaff.staffMembershipId}', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.scopedStaff.userId}', NULL, '${JOURNEY_FIXTURES.scopedStaff.customRoleId}'),
      ('${JOURNEY_FIXTURES.zeroSiteManager.staffMembershipId}', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.zeroSiteManager.userId}', 'manager', NULL),
      ('${JOURNEY_FIXTURES.suspendedOwner.staffMembershipId}', '${JOURNEY_ORGANIZATIONS.suspended.id}',
       '${JOURNEY_FIXTURES.suspendedOwner.userId}', 'owner', NULL);
    INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
      ('00000000-0000-4000-8000-000000000520', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.owner.staffMembershipId}', '${JOURNEY_SITES.primary.id}'),
      ('00000000-0000-4000-8000-000000000521', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.manager.staffMembershipId}', '${JOURNEY_SITES.primary.id}'),
      ('00000000-0000-4000-8000-000000000522', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.multiOrganization.staffMembershipId}', '${JOURNEY_SITES.primary.id}'),
      ('00000000-0000-4000-8000-000000000523', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.multiOrganization.staffMembershipId}', '${JOURNEY_SITES.secondary.id}'),
      ('00000000-0000-4000-8000-000000000524', '${JOURNEY_ORGANIZATIONS.secondary.id}',
       '${JOURNEY_FIXTURES.multiOrganization.secondaryStaffMembershipId}', '${JOURNEY_SITES.foreign.id}'),
      ('00000000-0000-4000-8000-000000000525', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.scopedStaff.staffMembershipId}', '${JOURNEY_SITES.primary.id}'),
      ('00000000-0000-4000-8000-000000000526', '${JOURNEY_ORGANIZATIONS.suspended.id}',
       '${JOURNEY_FIXTURES.suspendedOwner.staffMembershipId}', '${JOURNEY_SITES.suspended.id}'),
      ('00000000-0000-4000-8000-000000000527', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_FIXTURES.multiOrganizationCashier.staffMembershipId}', '${JOURNEY_SITES.primary.id}'),
      ('00000000-0000-4000-8000-000000000528', '${JOURNEY_ORGANIZATIONS.secondary.id}',
       '${JOURNEY_FIXTURES.multiOrganizationCashier.secondaryStaffMembershipId}', '${JOURNEY_SITES.foreign.id}');
    INSERT INTO private.platform_admins(auth_user_id) VALUES ('${JOURNEY_FIXTURES.platformAdmin.userId}');
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status) VALUES
      ('${JOURNEY_FIXTURES.scopedStaff.memberId}', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_SITES.primary.id}', 'Journey', 'Reader', '+212600000060', 'active'),
      ('00000000-0000-4000-8000-000000000061', '${JOURNEY_ORGANIZATIONS.primary.id}',
       '${JOURNEY_SITES.secondary.id}', 'Journey', 'Second', '+212600000061', 'active'),
      ('00000000-0000-4000-8000-000000000062', '${JOURNEY_ORGANIZATIONS.suspended.id}',
       '${JOURNEY_SITES.suspended.id}', 'Journey', 'Suspended', NULL, 'inactive');
  `);

  for (const statement of statements) runSql(adminDatabaseUrl, statement);
}

function runPsql(args: string[]): Buffer {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^PG/i.test(name)));
  return execFileSync(pgProgram('psql'), ['-X', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
}

function runSql(adminDatabaseUrl: string, statement: string): void {
  runPsql([
    adminDatabaseUrl,
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    statement,
  ]);
}

function selectRows(adminDatabaseUrl: string, statement: string): Array<Record<string, unknown>> {
  const trimmed = statement.replace(/;\s*$/, '');
  let stdout: string;
  try {
    stdout = runPsql([
      adminDatabaseUrl,
      '-v',
      'ON_ERROR_STOP=1',
      '-t',
      '-A',
      '-c',
      `SELECT coalesce(json_agg(row_to_json(rows)), '[]') FROM (${trimmed}) rows`,
    ]).toString('utf8');
  } catch {
    throw new Error('The journey SELECT helper could not read the disposable database.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error('The journey SELECT helper received an unreadable database response.');
  }
  if (!isQueryRows(parsed)) {
    throw new Error('The journey SELECT helper received an unreadable database response.');
  }
  return parsed;
}

function isQueryRows(value: unknown): value is Array<Record<string, unknown>> {
  return Array.isArray(value) && value.every(
    (row: unknown) => typeof row === 'object' && row !== null && !Array.isArray(row),
  );
}

/**
 * The parts of a child process this harness needs in order to stop it.
 *
 * It is deliberately narrow: the label identifies the child in a failure, and
 * the accessors stay live so a real process is never reported as stopped
 * before it actually exited.
 */
export type StoppableChild = {
  /** Identifies the child in a cleanup failure. */
  label: string;
  /** The owned process id, or undefined when the process never started. */
  pid: number | undefined;
  /** Whether the child is still running right now. */
  isRunning: () => boolean;
  /** Signal exactly this child. */
  kill: (signal: NodeJS.Signals) => boolean;
  /** Resolves once the child has exited. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
};

/** A child process this harness owns, with its exit observed. */
type OwnedChild = StoppableChild & {
  child: ChildProcess;
  /** The spawn error, when the process could not be started at all. */
  spawnError: Error | undefined;
};

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Resolve true when the child exits within the window, false on timeout. */
async function raceExit(
  owned: StoppableChild,
  timeoutMs: number,
): Promise<boolean> {
  return Promise.race([
    owned.exited.then(() => true),
    delay(timeoutMs).then(() => false),
  ]);
}

function describeExit(owned: OwnedChild): string {
  if (owned.spawnError) return `: ${owned.spawnError.message}`;
  if (owned.child.signalCode) return ` (signal ${owned.child.signalCode})`;
  if (owned.child.exitCode !== null) return ` (exit code ${owned.child.exitCode})`;
  return '';
}

/** Start a local server process and keep its output out of the test log. */
function startLocalServer(
  entry: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  label: string,
): OwnedChild {
  const child = spawn(process.execPath, [entry, ...args], {
    cwd: APP_ROOT,
    env: { ...process.env, NODE_ENV: 'production', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let resolveExit!: (value: { code: number | null; signal: NodeJS.Signals | null }) => void;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      resolveExit = resolve;
    },
  );
  const owned: OwnedChild = {
    label,
    child,
    get pid() {
      return child.pid;
    },
    isRunning: () => child.exitCode === null && child.signalCode === null,
    kill: (signal) => child.kill(signal),
    exited,
    spawnError: undefined,
  };
  let settled = false;
  const settle = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (settled) return;
    settled = true;
    resolveExit({ code, signal });
  };
  child.once('exit', (code, signal) => settle(code, signal));
  child.once('error', (error) => {
    owned.spawnError = error;
    settle(null, null);
  });
  lifecycle({ event: 'process-start', resource: label, pid: child.pid });
  let output = '';
  let partial = '';
  if (SERVER_TIMINGS_ENABLED) {
    const artifactRoot = process.env.E2E_ARTIFACT_ROOT;
    const profile = artifactRoot
      ? join(resolve(artifactRoot, 'server-logs'), `${process.pid}-${child.pid}-timings.jsonl`)
      : undefined;
    if (artifactRoot) mkdirSync(resolve(artifactRoot, 'server-logs'), { recursive: true });
    child.stdout?.on('data', (data: Buffer) => {
      const lines = (partial + data.toString()).split('\n');
      partial = (lines.pop() ?? '').slice(-16384);
      for (const line of lines) {
        if (/^\{"event":"(?:gymtrack\.web\.(?:render|response|api\.(?:headers|body|stream))|gymtrack\.journey\.(?:database|http)|http\.server\.request\.(?:completed|db_transaction\.settled_after_close))"/.test(line)) {
          if (profile) appendFileSync(profile, line + '\n');
          notifyServerTiming(line);
        }
      }
    });
  }
  const collect = (data: Buffer): void => {
    output = (output + data.toString()).slice(-256 * 1024);
    if (!process.env.E2E_ARTIFACT_ROOT) return;
    try {
      const directory = resolve(process.env.E2E_ARTIFACT_ROOT, 'server-logs');
      mkdirSync(directory, { recursive: true });
      const redacted = output
        .replace(/postgres(?:ql)?:\/\/[^\s"']+/g, '[database URL redacted]')
        .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[JWT redacted]');
      writeFileSync(join(directory, `${process.pid}-${child.pid}-${label.replaceAll(' ', '-')}.log`), redacted);
    } catch {
      process.stderr.write('Could not save server evidence; process ownership is unchanged.\n');
    }
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  return owned;
}

/**
 * Stop one owned child and wait for it to be gone.
 *
 * SIGTERM first; SIGKILL only for this exact child if it does not exit in
 * time. No process is ever matched by name or by port.
 */
/**
 * Stop one owned child and confirm that it is gone.
 *
 * SIGTERM first; SIGKILL only for this exact child if it does not exit in
 * time. No process is ever matched by name or by port. When the exit still
 * cannot be confirmed, the failure is reported so the caller can keep
 * releasing the other resources and surface the problem.
 */
export async function stopOwnedChild(
  owned: StoppableChild,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  if (owned.pid === undefined) return;
  if (!owned.isRunning()) return;
  owned.kill('SIGTERM');
  if (await raceExit(owned, timeoutMs)) return;
  owned.kill('SIGKILL');
  if (await raceExit(owned, timeoutMs)) return;
  throw new Error(
    `The ${owned.label} (pid ${owned.pid}) did not exit after SIGTERM and SIGKILL; it was left for the operating system to reap.`,
  );
}

function startApiProcess(
  databasePort: number,
  databaseName: string,
  activatedActions: readonly string[],
  mailUrl: string,
  autoArchive: boolean,
): OwnedChild {
  const entry = join(APP_ROOT, 'apps/api/dist/bundle/main.mjs');
  if (!existsSync(entry)) {
    throw new Error(
      'The API build is missing. Run `pnpm build:api` before the browser acceptance run.',
    );
  }
  return startLocalServer(
    entry,
    [],
    {
      ...traceEnvironment,
      NODE_ENV: 'test',
      PORT: String(LOCAL_API_PORT),
      DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${databasePort}/${databaseName}?max=1`,
      SUPABASE_URL: LOCAL_AUTH_URL,
      SUPABASE_PUBLISHABLE_KEY: LOCAL_PUBLISHABLE_KEY,
      SUPABASE_SECRET_KEY: LOCAL_ADMIN_KEY,
      RESEND_API_URL: mailUrl,
      RESEND_API_KEY: LOCAL_MAIL_KEY,
      MAIL_FROM: 'Gymtrack <journey@example.test>',
      MAIL_LOGIN_URL: `${LOCAL_WEB_URL}/login`,
      CORS_ALLOWED_ORIGINS: LOCAL_WEB_URL,
      RBAC_CUSTOM_ROLE_ACTIONS: activatedActions.join(','),
      DEMO_REQUEST_TRUSTED_PROXY_HOPS: '0',
      AUTO_ARCHIVE_ENABLED: String(autoArchive),
    },
    'API process',
  );
}

/**
 * Wait until an owned server answers on its health URL.
 *
 * The wait is bounded and aborts as soon as the owned child exits, so a
 * foreign server that already holds the port cannot establish readiness: this
 * harness only trusts a response from a child that is still running.
 */
async function waitForServer(
  url: string,
  label: string,
  timeoutMs: number,
  owned: OwnedChild,
): Promise<void> {
  // Let a failed bind surface before any response is trusted.
  if (await raceExit(owned, READY_SETTLE_MS)) {
    throw new Error(
      `The local ${label} exited before it became ready${describeExit(owned)}.`,
    );
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (owned.child.exitCode !== null || owned.child.signalCode !== null) {
      throw new Error(
        `The local ${label} exited before it became ready${describeExit(owned)}.`,
      );
    }
    try {
      // The probe is bounded: a foreign listener on the port may accept the
      // connection and never answer, and the wait must not hang on it.
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // The server is still starting, or the port answers for someone else.
    }
    await delay(200);
  }
  throw new Error(`The local ${label} did not become ready in time.`);
}

/** How long an owned child must survive before its HTTP answer is trusted. */
const READY_SETTLE_MS = 500;

/**
 * Start the built web application against the local API and auth server.
 *
 * The web build inlines `NEXT_PUBLIC_*` into the browser bundle, so it must
 * have been built against the same local origins this harness serves. The
 * runner script performs that build with exactly these values.
 */
function writeStartupReceipt(state: { withWeb: boolean; ephemeralPorts: boolean }): void {
  const artifactRoot = process.env.E2E_ARTIFACT_ROOT;
  if (!artifactRoot) return;
  const root = resolve(artifactRoot);
  mkdirSync(root, { recursive: true });
  const payload = JSON.stringify(
    {
      version: 1,
      workerPid: process.pid,
      startedAt: new Date().toISOString(),
      ephemeralPorts: state.ephemeralPorts,
      origins: {
        ...(state.withWeb ? { web: LOCAL_WEB_URL } : {}),
        api: LOCAL_API_URL,
        auth: LOCAL_AUTH_URL,
      },
      ready: {
        web: state.withWeb,
        api: true,
        auth: true,
        database: true,
      },
    },
    null,
    2,
  );
  for (const name of [`startup-${process.pid}.json`, 'startup.json']) {
    const target = join(root, name);
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(temporary, payload, { mode: 0o600 });
    renameSync(temporary, target);
  }
}

async function startWebApiProxy(
  responseStatus?: HarnessOptions['webApiResponseStatus'],
  responseCompletion?: HarnessOptions['webApiResponseCompletion'],
  requestAborted?: HarnessOptions['webApiRequestAborted'],
) {
  const server = createHttpServer((incoming, response) => {
    const method = incoming.method ?? 'GET';
    const path = incoming.url ?? '/';
    response.on('finish', () => {
      if (responseCompletion) responseCompletion({ method, path, status: response.statusCode ?? 0 });
    });
    response.on('close', () => {
      if (requestAborted && !response.writableFinished) requestAborted({ method, path });
    });
    const forward = (override: number | undefined) => {
      if (override !== undefined) {
        response.writeHead(override, { 'content-type': 'application/json' });
        response.end('{}');
        return;
      }
      const upstream = httpRequest({ hostname: '127.0.0.1', port: LOCAL_API_PORT, method, path, headers: incoming.headers }, result => {
        response.writeHead(result.statusCode ?? 502, result.headers);
        result.pipe(response);
      });
      upstream.on('error', () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      response.on('close', () => upstream.destroy());
      incoming.pipe(upstream);
    };
    void Promise.resolve(responseStatus ? responseStatus({ method, path }) : undefined).then(forward);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback API proxy port.');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: (): Promise<void> => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

function startWebProcess(serverApiUrl = LOCAL_API_URL): OwnedChild {
  const entry = join(
    APP_ROOT,
    'apps/web/node_modules/next/dist/bin/next',
  );
  if (!existsSync(entry)) {
    throw new Error('The web application is not installed.');
  }
  return startLocalServer(
    entry,
    ['start', 'apps/web', '--hostname', '127.0.0.1', '--port', String(LOCAL_WEB_PORT)],
    {
      ...traceEnvironment,
      GYMTRACK_API_URL: serverApiUrl,
      GYMTRACK_SUPABASE_URL: LOCAL_AUTH_URL,
      NEXT_PUBLIC_API_URL: LOCAL_API_URL,
      NEXT_PUBLIC_SUPABASE_URL: LOCAL_AUTH_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: LOCAL_PUBLISHABLE_KEY,
      GYMTRACK_API_PROTECTION_BYPASS_SECRET: '',
    },
    'web process',
  );
}
