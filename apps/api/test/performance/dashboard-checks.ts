import type { SectionFailure, Verdict } from './dashboard-outcome.js';
import { isAcceptable } from './dashboard-outcome.js';

export type RecoveryObservation = {
  actor: string;
  verdict: Verdict;
  digest: string;
  unexpected_reports: number;
  sections_degraded: readonly string[];
  section_failures: readonly SectionFailure[];
};

export type RecoveryVerification = {
  checked: boolean;
  mismatches: readonly string[];
  foreign_identifiers: readonly string[];
};

export function recoveryFailures(input: {
  label: string;
  denied: boolean;
  observation: RecoveryObservation;
  verification: RecoveryVerification;
  reference: string | undefined;
}): string[] {
  const { label, denied, observation, verification, reference } = input;
  const failures: string[] = [];
  if (!isAcceptable(observation.verdict)) failures.push(`${label}: verdict ${observation.verdict}`);
  if (observation.sections_degraded.length > 0 || observation.section_failures.length > 0) failures.push(`${label}: degraded recovery`);
  if (observation.unexpected_reports > 0) failures.push(`${label}: ${observation.unexpected_reports} unexpected error reports`);
  if (!verification.checked) failures.push(`${label}: recovery result was not verified`);
  if (verification.mismatches.length > 0) failures.push(`${label}: ${verification.mismatches.slice(0, 3).join('; ')}`);
  if (verification.foreign_identifiers.length > 0) failures.push(`${label}: ${verification.foreign_identifiers.length} foreign identifiers`);
  if (!denied) {
    if (reference === undefined) failures.push(`${label}: no validated reference digest`);
    else if (observation.digest !== reference) failures.push(`${label}: digest differs from the validated reference`);
  }
  return failures;
}

export function attemptCountFailures(label: string, expected: number, actual: number): string[] {
  if (expected < 1) return [`${label}: expected attempt count ${expected} is not positive`];
  if (actual === 0) return [`${label}: zero attempts were measured`];
  return actual === expected ? [] : [`${label}: expected ${expected} attempts, measured ${actual}`];
}

export function cellCountFailures(
  cells: readonly { workload: string; level: number; rounds: number; observations: readonly unknown[] }[],
  options: { levels: readonly number[]; rounds: number; workloads: readonly string[] },
): string[] {
  const failures: string[] = [];
  const expectedCells = options.levels.length * options.workloads.length;
  if (cells.length !== expectedCells) failures.push(`concurrency: expected ${expectedCells} measurement cells, found ${cells.length}`);
  for (const cell of cells) {
    failures.push(...attemptCountFailures(`concurrency ${cell.workload} x${cell.level}`, cell.level * options.rounds, cell.observations.length));
  }
  return failures;
}

export function lifecycleCountFailures(
  lifecycle: { cold: readonly unknown[]; warm: Record<string, { observations: readonly unknown[] }> },
  expected: { actors: number; warmRuns: number },
): string[] {
  return [
    ...attemptCountFailures('cold', expected.actors, lifecycle.cold.length),
    ...attemptCountFailures('warm actors', expected.actors, Object.keys(lifecycle.warm).length),
    ...Object.entries(lifecycle.warm).flatMap(([actor, measured]) => attemptCountFailures(`warm ${actor}`, expected.warmRuns, measured.observations.length)),
  ];
}
