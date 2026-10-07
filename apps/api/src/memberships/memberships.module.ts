import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { MembershipsController } from './memberships.controller.js';
import { MembershipsReadService } from './memberships-read.service.js';
import { MembershipsWriteService } from './memberships-write.service.js';

@Module({
  imports: [AuthModule],
  controllers: [MembershipsController],
  providers: [MembershipsReadService, MembershipsWriteService],
})
export class MembershipsModule {}