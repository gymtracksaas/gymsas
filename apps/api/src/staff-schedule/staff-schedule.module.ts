import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { StaffScheduleController } from './staff-schedule.controller.js';
import { StaffScheduleService } from './staff-schedule.service.js';
@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [StaffScheduleController],
  providers: [StaffScheduleService],
})
export class StaffScheduleModule {}
