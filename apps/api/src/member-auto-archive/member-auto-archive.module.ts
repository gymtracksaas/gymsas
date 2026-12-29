import { Module } from '@nestjs/common';
import { MemberAutoArchiveJobController } from './member-auto-archive-job.controller.js';
import { MemberAutoArchiveJobService } from './member-auto-archive-job.service.js';
import { MemberAutoArchiveService } from './member-auto-archive.service.js';

@Module({
  controllers: [MemberAutoArchiveJobController],
  providers: [MemberAutoArchiveJobService, MemberAutoArchiveService],
  exports: [MemberAutoArchiveService],
})
export class MemberAutoArchiveModule {}
