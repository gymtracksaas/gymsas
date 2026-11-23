import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MembershipDeadlinesController } from './membership-deadlines.controller.js';
import { MembershipDeadlinesService } from './membership-deadlines.service.js';
import { RenewalService } from './renewal.service.js';

@Module({
  imports: [AuthModule],
  controllers: [MembershipDeadlinesController],
  providers: [MembershipDeadlinesService, RenewalService],
})
export class MembershipDeadlinesModule {}
