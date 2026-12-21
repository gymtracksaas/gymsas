import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';

import { AccessCheckController } from './access-check.controller.js';
import { AccessCheckService } from './access-check.service.js';
import { MeController } from './me.controller.js';
import { MeService } from './me.service.js';

@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [MeController, AccessCheckController],
  providers: [MeService, AccessCheckService],
  exports: [MeService],
})
export class MeModule {}
