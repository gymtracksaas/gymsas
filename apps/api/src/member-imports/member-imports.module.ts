import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MemberImportsController } from './member-imports.controller.js';
import { MemberImportsService } from './member-imports.service.js';

@Module({
  imports: [AuthModule],
  controllers: [MemberImportsController],
  providers: [MemberImportsService],
})
export class MemberImportsModule {}
