import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { CoverageBatchService } from './coverage-batch.service.js';
import { MembershipPaymentService } from './membership-payment.service.js';
import { MembershipsController } from './memberships.controller.js';
import { MembershipsReadService } from './memberships-read.service.js';
import { MembershipsWriteService } from './memberships-write.service.js';

@Module({
  // AuthorizationModule exports the rollout state the Membership services
  // inject. Without it Nest cannot resolve the dependency and the API refuses
  // to start.
  imports: [AuthModule, AuthorizationModule],
  controllers: [MembershipsController],
  providers: [CoverageBatchService, MembershipPaymentService, MembershipsReadService, MembershipsWriteService],
})
export class MembershipsModule {}
