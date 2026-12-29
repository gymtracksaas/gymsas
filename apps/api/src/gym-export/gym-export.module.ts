import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { GymExportController } from './gym-export.controller.js';
import { GymExportService } from './gym-export.service.js';

@Module({
  imports: [AuthModule],
  controllers: [GymExportController],
  providers: [GymExportService],
})
export class GymExportModule {}
