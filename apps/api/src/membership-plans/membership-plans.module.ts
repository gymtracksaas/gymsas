import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MembershipPlansController } from './membership-plans.controller.js';
import { MembershipPlansReadService } from './membership-plans-read.service.js';
import { MembershipPlansWriteService } from './membership-plans-write.service.js';

@Module({
  imports: [AuthModule],
  controllers: [MembershipPlansController],
  providers: [MembershipPlansReadService, MembershipPlansWriteService],
})
export class MembershipPlansModule {}
