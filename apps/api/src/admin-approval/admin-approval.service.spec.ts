import { afterEach, describe, expect, it } from 'vitest';

import { reportMarkFailedPersistenceFailure } from './admin-approval.service.js';
import {
  setActiveTelemetryRuntime,
  type TelemetryRuntime,
  type UnexpectedErrorInput,
} from '../telemetry/telemetry.runtime.js';

function runtimeStub(
  reportUnexpectedError: TelemetryRuntime['reportUnexpectedError'],
): TelemetryRuntime {
  return {
    reportUnexpectedError,
    traceDatabaseOperation: async (_operation, work) => work(() => undefined),
  };
}

describe('reportMarkFailedPersistenceFailure', () => {
  afterEach(() => {
    setActiveTelemetryRuntime(undefined);
  });

  it('reports one sanitized signal distinguishing the initial and persistence failures', () => {
    const reports: UnexpectedErrorInput[] = [];
    setActiveTelemetryRuntime(
      runtimeStub((input) => {
        reports.push(input);
      }),
    );
    const persistenceError = Object.assign(
      new Error('canary raw sql failure canary@example.ma +212612345678'),
      { code: '42501' },
    );

    reportMarkFailedPersistenceFailure({
      persistenceError,
      failureCode: 'PROVISIONING_INTERNAL_ERROR',
      operationId: '11111111-2222-4333-8444-555555555555',
      fence: 3,
    });

    expect(reports).toEqual([
      {
        route: 'unmatched',
        method: 'OTHER',
        status: 500,
        errorCategory: 'admin_provisioning_failure_persistence_failed',
        failureCode: 'PROVISIONING_INTERNAL_ERROR',
        operationId: '11111111-2222-4333-8444-555555555555',
        fence: 3,
        errorName: 'PostgresError',
        pgCode: '42501',
      },
    ]);
    const serialized = JSON.stringify(reports);
    expect(serialized).not.toContain('canary raw sql failure');
    expect(serialized).not.toContain('canary@example.ma');
    expect(serialized).not.toContain('+212612345678');
  });

  it('never throws when telemetry is absent or its reporter throws', () => {
    const input = {
      persistenceError: new Error('persistence failed'),
      failureCode: 'PROVISIONING_INTERNAL_ERROR' as const,
      operationId: '11111111-2222-4333-8444-555555555555',
      fence: 1,
    };

    setActiveTelemetryRuntime(undefined);
    expect(() => reportMarkFailedPersistenceFailure(input)).not.toThrow();

    setActiveTelemetryRuntime(
      runtimeStub(() => {
        throw new Error('telemetry boom');
      }),
    );
    expect(() => reportMarkFailedPersistenceFailure(input)).not.toThrow();
  });
});
