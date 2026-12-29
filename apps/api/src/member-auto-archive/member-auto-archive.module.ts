import { Module } from '@nestjs/common';
import { MemberAutoArchiveJobController } from './member-auto-archive-job.controller.js';
import { MemberAutoArchiveJobService } from './member-auto-archive-job.service.js';

@Module({
  controllers: [MemberAutoArchiveJobController],
  providers: [MemberAutoArchiveJobService],
})
export class MemberAutoArchiveModule {}
