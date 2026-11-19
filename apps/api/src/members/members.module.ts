import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { MembersController } from './members.controller.js';
import { MembersReadService } from './members-read.service.js';
import { MembersWriteService } from './members-write.service.js';

@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [MembersController],
  providers: [MembersReadService, MembersWriteService],
})
export class MembersModule {}
