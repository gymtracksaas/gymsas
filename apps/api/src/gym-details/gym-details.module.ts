import { Module } from '@nestjs/common';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { GymDetailsController } from './gym-details.controller.js';
import { GymDetailsService } from './gym-details.service.js';

@Module({
  imports: [DatabaseModule, AuthorizationModule],
  controllers: [GymDetailsController],
  providers: [GymDetailsService],
})
export class GymDetailsModule {}
