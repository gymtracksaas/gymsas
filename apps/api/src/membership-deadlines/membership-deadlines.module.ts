import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { MembershipDeadlinesController } from './membership-deadlines.controller.js';
import { MembershipDeadlinesService } from './membership-deadlines.service.js';
import { RenewalService } from './renewal.service.js';

@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [MembershipDeadlinesController],
  providers: [MembershipDeadlinesService, RenewalService],
  exports: [MembershipDeadlinesService],
})
export class MembershipDeadlinesModule {}
