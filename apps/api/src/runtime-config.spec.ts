import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import {
  corsOriginsFrom,
  defaultApiPort,
  isCorsOriginAllowed,
  validateRuntimeConfig,
} from './runtime-config.js';

const VALID_DATABASE_URL = 'postgresql://gymtrack_runtime:synthetic@127.0.0.1:1/postgres';
const VALID_SUPABASE_URL = 'http://127.0.0.1:54321';

type EnvironmentOverrides = Record<string, string | undefined>;

/**
 * Applies the given environment for the duration of one assertion and restores
 * the previous values afterwards, so the shared worker process stays clean.
 */
function applyEnvironment(overrides: EnvironmentOverrides): () => void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

/**
 * Builds the real configuration module with the production validator
 * registered, exactly as the application module registers it.
 */
async function configModuleFor(overrides: EnvironmentOverrides) {
  const restore = applyEnvironment(overrides);
  try {
    return await ConfigModule.forRoot({
      isGlobal: false,
      ignoreEnvFile: true,
      validate: validateRuntimeConfig,
    });
  } finally {
    restore();
  }
}

/** Returns the error the configuration module rejected with. */
async function rejectionFrom(startup: Promise<unknown>): Promise<Error> {
  try {
    await startup;
  } catch (caught) {
    return caught as Error;
  }
  throw new Error('expected the configuration module to reject');
}

async function validatedConfigFor(
  overrides: EnvironmentOverrides,
): Promise<ConfigService> {
  const dynamicModule = await configModuleFor(overrides);
  const moduleRef = await Test.createTestingModule({
    imports: [dynamicModule],
  }).compile();
  const configService = moduleRef.get(ConfigService);
  await moduleRef.close();
  return configService;
}

describe('runtime configuration', () => {
  it('uses a non-conflicting API port and permits the local web origin by default', () => {
    expect(defaultApiPort).toBe(3001);
    expect(isCorsOriginAllowed('http://localhost:3000', corsOriginsFrom(undefined))).toBe(true);
  });

  it('allows only explicitly configured origins', () => {
    const allowed = corsOriginsFrom('https://preview.example.test, https://dev.example.test');

    expect(isCorsOriginAllowed('https://preview.example.test', allowed)).toBe(true);
    expect(isCorsOriginAllowed('https://attacker.example', allowed)).toBe(false);
  });

  it('rejects wildcard origins', () => {
    expect(() => corsOriginsFrom('*')).toThrow(/exact origins/);
  });
});

describe('essential configuration validation', () => {
  it.each([
    { name: 'missing', databaseUrl: undefined },
    { name: 'empty', databaseUrl: '' },
    { name: 'blank', databaseUrl: '   ' },
  ])('rejects a $name DATABASE_URL before the API serves a request', async ({ databaseUrl }) => {
    await expect(
      configModuleFor({ DATABASE_URL: databaseUrl, SUPABASE_URL: VALID_SUPABASE_URL }),
    ).rejects.toThrow(/^DATABASE_URL/);
  });

  it.each([
    { name: 'malformed', databaseUrl: 'not-a-postgres-url' },
    { name: 'unsupported protocol', databaseUrl: 'https://db.example.test/postgres' },
    { name: 'without a host', databaseUrl: 'postgresql://' },
  ])('rejects a $name DATABASE_URL before the API serves a request', async ({ databaseUrl }) => {
    await expect(
      configModuleFor({ DATABASE_URL: databaseUrl, SUPABASE_URL: VALID_SUPABASE_URL }),
    ).rejects.toThrow(/^DATABASE_URL/);
  });

  it.each([
    { name: 'missing', supabaseUrl: undefined },
    { name: 'empty', supabaseUrl: '' },
    { name: 'blank', supabaseUrl: '  ' },
  ])('rejects a $name SUPABASE_URL before the API serves a request', async ({ supabaseUrl }) => {
    await expect(
      configModuleFor({ DATABASE_URL: VALID_DATABASE_URL, SUPABASE_URL: supabaseUrl }),
    ).rejects.toThrow(/^SUPABASE_URL/);
  });

  it.each([
    { name: 'malformed', supabaseUrl: 'not-a-url' },
    { name: 'unsupported protocol', supabaseUrl: 'ftp://project.supabase.co' },
  ])('rejects a $name SUPABASE_URL before the API serves a request', async ({ supabaseUrl }) => {
    await expect(
      configModuleFor({ DATABASE_URL: VALID_DATABASE_URL, SUPABASE_URL: supabaseUrl }),
    ).rejects.toThrow(/^SUPABASE_URL/);
  });

  it('accepts the supported PostgreSQL and Supabase URLs, including loopback fixtures', async () => {
    const config = await validatedConfigFor({
      DATABASE_URL: VALID_DATABASE_URL,
      SUPABASE_URL: VALID_SUPABASE_URL,
      NODE_ENV: 'test',
    });

    expect(config.get('DATABASE_URL')).toBe(VALID_DATABASE_URL);
    expect(config.get('SUPABASE_URL')).toBe(VALID_SUPABASE_URL);
  });

  it.each([
    ['development', 'http://localhost:54321'],
    ['test', 'http://[::1]:54321'],
    [undefined, VALID_SUPABASE_URL],
  ])('accepts loopback HTTP in %s mode', async (nodeEnv, supabaseUrl) => {
    await expect(configModuleFor({
      DATABASE_URL: VALID_DATABASE_URL,
      SUPABASE_URL: supabaseUrl,
      NODE_ENV: nodeEnv,
    })).resolves.toBeDefined();
  });

  it.each([
    ['development', 'http://localhost.example.test'],
    ['test', 'http://192.168.1.10:54321'],
    [undefined, 'http://project.supabase.co/?token=synthetic-token-sentinel'],
    ['production', VALID_SUPABASE_URL],
  ])('rejects disallowed Supabase HTTP in %s mode', async (nodeEnv, supabaseUrl) => {
    const error = await rejectionFrom(configModuleFor({
      DATABASE_URL: VALID_DATABASE_URL,
      SUPABASE_URL: supabaseUrl,
      NODE_ENV: nodeEnv,
    }));

    expect(error.message).toMatch(/^SUPABASE_URL must use https:\/\//);
    expect(error.message).not.toContain('synthetic-token-sentinel');
  });

  it('accepts the hosted-style PostgreSQL and Supabase URLs', async () => {
    const databaseUrl =
      'postgresql://gymtrack_runtime:synthetic@aws-0-eu-central-1.pooler.supabase.com:5432/postgres';
    const supabaseUrl = 'https://project.supabase.co';
    const config = await validatedConfigFor({
      DATABASE_URL: databaseUrl,
      SUPABASE_URL: supabaseUrl,
      NODE_ENV: 'production',
    });

    expect(config.get('DATABASE_URL')).toBe(databaseUrl);
    expect(config.get('SUPABASE_URL')).toBe(supabaseUrl);
  });

  it('keeps unrelated and optional configuration unchanged and never requires it', async () => {
    const config = await validatedConfigFor({
      DATABASE_URL: VALID_DATABASE_URL,
      SUPABASE_URL: VALID_SUPABASE_URL,
      CORS_ALLOWED_ORIGINS: 'https://preview.example.test',
      RBAC_CUSTOM_ROLE_ACTIONS: 'members.read',
      DEMO_REQUEST_RELAY_SECRET: 'synthetic-relay-secret',
      OBSERVE_ENABLED: 'false',
      SUPABASE_PUBLISHABLE_KEY: 'synthetic-publishable-key',
    });

    expect(config.get('CORS_ALLOWED_ORIGINS')).toBe('https://preview.example.test');
    expect(config.get('RBAC_CUSTOM_ROLE_ACTIONS')).toBe('members.read');
    expect(config.get('DEMO_REQUEST_RELAY_SECRET')).toBe('synthetic-relay-secret');
    expect(config.get('OBSERVE_ENABLED')).toBe('false');
    expect(config.get('SUPABASE_PUBLISHABLE_KEY')).toBe('synthetic-publishable-key');
    expect(config.get('DEMO_REQUEST_TRUSTED_PROXY_HOPS')).toBeUndefined();
  });

  it('never echoes the rejected value in a validation error', async () => {
    const malformed = 'not-a-postgres-url database-url-sentinel';
    const withPassword = 'postgresql://gymtrack_runtime:database-password-sentinel@';

    const malformedError = await rejectionFrom(
      configModuleFor({
        DATABASE_URL: malformed,
        SUPABASE_URL: VALID_SUPABASE_URL,
      }),
    );
    const passwordError = await rejectionFrom(
      configModuleFor({
        DATABASE_URL: withPassword,
        SUPABASE_URL: VALID_SUPABASE_URL,
      }),
    );

    expect(malformedError).toBeInstanceOf(Error);
    expect(malformedError.message).toMatch(/^DATABASE_URL/);
    expect(malformedError.message).not.toContain('database-url-sentinel');
    expect(malformedError.message).not.toContain(malformed);
    expect(passwordError).toBeInstanceOf(Error);
    expect(passwordError.message).toMatch(/^DATABASE_URL/);
    expect(passwordError.message).not.toContain('database-password-sentinel');
    expect(passwordError.message).not.toContain(withPassword);
  });

  it('never echoes a Supabase credential in a validation error', async () => {
    const withPassword = 'https://project:supabase-password-sentinel@';

    const error = await rejectionFrom(
      configModuleFor({
        DATABASE_URL: VALID_DATABASE_URL,
        SUPABASE_URL: withPassword,
      }),
    );

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/^SUPABASE_URL/);
    expect(error.message).not.toContain('supabase-password-sentinel');
    expect(error.message).not.toContain(withPassword);
  });
});
