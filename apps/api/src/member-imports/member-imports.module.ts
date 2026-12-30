import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module.js';
import { MemberImportDraftsService } from './member-import-drafts.service.js';
import { MemberImportsController } from './member-imports.controller.js';
import { MemberImportsService } from './member-imports.service.js';
import { PreparedImportsController } from './prepared-imports.controller.js';
import { PreparedImportsService } from './prepared-imports.service.js';

@Module({
  imports: [AuthModule, PlatformAdminModule],
  controllers: [MemberImportsController, PreparedImportsController],
  providers: [MemberImportsService, MemberImportDraftsService, PreparedImportsService],
})
export class MemberImportsModule {}
