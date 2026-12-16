export const workloadNames = ['owner', 'restricted', 'summary_only', 'single_tenant', 'mixed_tenant'] as const;
export type WorkloadName = (typeof workloadNames)[number];

export const profileNames = ['tiny', 'standard', 'large', 'history_heavy', 'recent_heavy'] as const;
export type ProfileName = (typeof profileNames)[number];

export const modes = ['acceptance', 'stress'] as const;
export type PerfMode = (typeof modes)[number];

type Environment = Record<string, string | undefined>;

export function integer(name: string, raw: string | undefined, fallback: number | undefined, minimum = 1, maximum = 100_000): number {
  if (raw === undefined) {
    if (fallback === undefined) throw new Error(`${name} is required`);
    return fallback;
  }
  const text = raw.trim();
  if (!/^\d+$/.test(text)) throw new Error(`${name} must be an integer, got "${raw}"`);
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be between ${minimum} and ${maximum}, got "${raw}"`);
  }
  return value;
}

export function list<T extends string>(name: string, raw: string | undefined, allowed: readonly T[], fallback: readonly T[]): T[] {
  if (raw === undefined) return [...fallback];
  const items = raw.split(',').map((item) => item.trim());
  if (items.length === 0 || items.some((item) => item === '')) throw new Error(`${name} must be a non-empty comma-separated list`);
  const unknown = items.filter((item): item is string => !(allowed as readonly string[]).includes(item));
  if (unknown.length > 0) throw new Error(`${name} has unknown values: ${unknown.join(', ')}; allowed: ${allowed.join(', ')}`);
  return items as T[];
}

export function parsePerfConfig(env: Environment) {
  const mode = env.GYMTRACK_PERF_MODE ?? 'acceptance';
  if (!(modes as readonly string[]).includes(mode)) throw new Error(`GYMTRACK_PERF_MODE must be one of ${modes.join(', ')}, got "${mode}"`);
  const profile = env.GYMTRACK_PERF_PROFILE;
  if (profile !== undefined && !(profileNames as readonly string[]).includes(profile)) {
    throw new Error(`GYMTRACK_PERF_PROFILE must be one of ${profileNames.join(', ')}, got "${profile}"`);
  }
  const levels = (env.GYMTRACK_PERF_LADDER_LEVELS ?? '1,2,4,8').split(',').map((item) => integer('GYMTRACK_PERF_LADDER_LEVELS entry', item, undefined, 1, 64));
  return {
    mode: mode as PerfMode,
    profile: profile as ProfileName | undefined,
    scale: {
      members: integer('GYMTRACK_PERF_MEMBERS', env.GYMTRACK_PERF_MEMBERS, 10_000),
      payments: integer('GYMTRACK_PERF_PAYMENTS', env.GYMTRACK_PERF_PAYMENTS, 100_000, 1, 10_000_000),
      warmRuns: integer('GYMTRACK_PERF_WARM_RUNS', env.GYMTRACK_PERF_WARM_RUNS, 15),
      warmupRuns: integer('GYMTRACK_PERF_WARMUP_RUNS', env.GYMTRACK_PERF_WARMUP_RUNS, 3, 0),
      concurrency: integer('GYMTRACK_PERF_CONCURRENCY', env.GYMTRACK_PERF_CONCURRENCY, 8, 1, 64),
    },
    ladder: {
      levels,
      rounds: integer('GYMTRACK_PERF_LADDER_ROUNDS', env.GYMTRACK_PERF_LADDER_ROUNDS, 5),
      workloads: list('GYMTRACK_PERF_LADDER_WORKLOADS', env.GYMTRACK_PERF_LADDER_WORKLOADS, workloadNames, ['owner', 'restricted', 'summary_only', 'single_tenant', 'mixed_tenant']),
    },
  };
}

export type PerfConfig = ReturnType<typeof parsePerfConfig>;
