import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { GymHistoryController } from './gym-history.controller.js';
import { GymHistoryService } from './gym-history.service.js';

@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [GymHistoryController],
  providers: [GymHistoryService],
})
export class GymHistoryModule {}
