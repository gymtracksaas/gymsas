import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { MemberAutoArchiveJobService, type ArchiveRunOutcome } from './member-auto-archive-job.service.js';

@Controller('internal/jobs')
export class MemberAutoArchiveJobController {
  constructor(private readonly job: MemberAutoArchiveJobService) {}

  @Get('member-auto-archive')
  run(@Req() request: Request): Promise<{ outcome: ArchiveRunOutcome }> {
    return this.job.run({ method: request.method, authorization: request.headers.authorization });
  }
}
