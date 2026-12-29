import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MemberImportDraftsService } from './member-import-drafts.service.js';
import { MemberImportsController } from './member-imports.controller.js';
import { MemberImportsService } from './member-imports.service.js';

@Module({
  imports: [AuthModule],
  controllers: [MemberImportsController],
  providers: [MemberImportsService, MemberImportDraftsService],
})
export class MemberImportsModule {}
