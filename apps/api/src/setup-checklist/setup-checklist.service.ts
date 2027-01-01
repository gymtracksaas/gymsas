import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  deferredInput,
  withCustomerWrite,
} from '../customer-domain/scope/customer-scope.js';
import { DatabaseService } from '../database/database.service.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import { skippedSetupSteps, type OptionalSetupStep } from './optional-steps.js';
import { parseSetupChecklistUpdate } from './setup-checklist.validation.js';

type SetupChecklistStateRow = {
  hidden: boolean;
  skippedStaff: boolean;
  skippedOffers: boolean;
  skippedInsurance: boolean;
  skippedFees: boolean;
  skippedSchedule: boolean;
};

type SetupChecklistState = {
  visible: boolean;
  skippedSteps: OptionalSetupStep[];
};

const skippedColumns = {
  staff: sql`skipped_staff`,
  offers: sql`skipped_offers`,
  insurance: sql`skipped_insurance`,
  fees: sql`skipped_fees`,
  schedule: sql`skipped_schedule`,
} as const;
const returnedState = sql`hidden, skipped_staff AS "skippedStaff", skipped_offers AS "skippedOffers", skipped_insurance AS "skippedInsurance", skipped_fees AS "skippedFees", skipped_schedule AS "skippedSchedule"`;

@Injectable()
export class SetupChecklistService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async update(
    user: AuthenticatedUser | undefined,
    organizationHeader: unknown,
    body: unknown,
  ): Promise<SetupChecklistState> {
    if (!user) throw new CustomerDomainError('UNAUTHENTICATED');
    const deferred = deferredInput(() => parseSetupChecklistUpdate(body));
    try {
      return await withCustomerWrite(
        this.database,
        user,
        { organizationHeader, resource: 'sites', rbacRollout: this.rollout },
        async (tx, scope) => {
          if (scope.role !== 'owner')
            throw new CustomerDomainError('FORBIDDEN');
          const input = deferred.value();
          const rows = !('step' in input)
            ? await runObservedDatabaseTransaction(
                'setup_checklist_update',
                () =>
                  tx.execute<SetupChecklistStateRow>(sql`
                INSERT INTO app.organization_setup_checklists (organization_id, hidden)
                VALUES (${scope.organizationId}, ${input.action === 'hide'})
                ON CONFLICT (organization_id) DO UPDATE SET
                  hidden = excluded.hidden,
                  updated_at = now()
                RETURNING ${returnedState}
              `),
              )
            : await runObservedDatabaseTransaction(
                'setup_checklist_update',
                () =>
                  tx.execute<SetupChecklistStateRow>(sql`
                INSERT INTO app.organization_setup_checklists (organization_id, ${skippedColumns[input.step]})
                VALUES (${scope.organizationId}, ${input.action === 'skip'})
                ON CONFLICT (organization_id) DO UPDATE SET
                  ${skippedColumns[input.step]} = excluded.${skippedColumns[input.step]},
                  updated_at = now()
                RETURNING ${returnedState}
              `),
              );
          const row = rows[0];
          if (!row) throw new Error('Missing setup checklist state');
          return {
            visible: row.hidden !== true,
            skippedSteps: skippedSetupSteps(row),
          };
        },
        deferred.validate,
      );
    } catch (error) {
      if (error instanceof CustomerDomainError) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }
}
