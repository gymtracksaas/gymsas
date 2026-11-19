import { Module } from '@nestjs/common';

import { rbacRolloutProvider, RbacRolloutState } from './rbac-rollout.js';

/**
 * Owns the rollout state custom-role enforcement is gated behind. Imported by
 * the modules whose routes consult the live authorization evaluator.
 */
@Module({
  providers: [rbacRolloutProvider],
  exports: [RbacRolloutState],
})
export class AuthorizationModule {}
