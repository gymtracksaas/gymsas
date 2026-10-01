import {
  Module,
} from '@nestjs/common';

import {
  AuthModule,
} from '../auth/auth.module.js';

import {
  OrganizationsController,
} from './organizations.controller.js';

import {
  OrganizationsRepository,
} from './organizations.repository.js';

import {
  OrganizationsService,
} from './organizations.service.js';
import {
  PlatformAdminGuard,
} from '../metadata/platform-admin.guard.js';

@Module({
  imports: [
    AuthModule,
  ],

  controllers: [
    OrganizationsController,
  ],

  providers: [
    OrganizationsService,
    OrganizationsRepository,
    PlatformAdminGuard,
  ],

  exports: [
    OrganizationsRepository,
  ],
})
export class OrganizationsModule {}