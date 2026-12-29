import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { GymDetailsController } from './gym-details.controller.js';
import { GymDetailsService } from './gym-details.service.js';

@Module({
  imports: [AuthModule, DatabaseModule, AuthorizationModule],
  controllers: [GymDetailsController],
  providers: [GymDetailsService],
})
export class GymDetailsModule {}
