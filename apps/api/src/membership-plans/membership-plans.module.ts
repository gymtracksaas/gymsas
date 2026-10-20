import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { MembershipPlansController } from './membership-plans.controller.js';
import { MembershipPlansReadService } from './membership-plans-read.service.js';
import { MembershipPlansWriteService } from './membership-plans-write.service.js';

@Module({
  // AuthorizationModule exports the rollout state the Plan read service
  // injects. Without it Nest cannot resolve the dependency and the API
  // refuses to start.
  imports: [AuthModule, AuthorizationModule],
  controllers: [MembershipPlansController],
  providers: [MembershipPlansReadService, MembershipPlansWriteService],
})
export class MembershipPlansModule {}
