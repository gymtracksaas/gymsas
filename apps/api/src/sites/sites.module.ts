import {
  Module,
} from '@nestjs/common';

import {
  AuthModule,
} from '../auth/auth.module.js';

import {
  OrganizationsModule,
} from '../organizations/organizations.module.js';

import {
  SitesController,
} from './sites.controller.js';

import {
  SitesRepository,
} from './sites.repository.js';

import {
  SitesService,
} from './sites.service.js';
import {
  PlatformAdminGuard,
} from '../metadata/platform-admin.guard.js';

@Module({
  imports: [
    AuthModule,
    OrganizationsModule,
    
  ],

  controllers: [
    SitesController,
  ],

  providers: [
    SitesRepository,
    SitesService,
    PlatformAdminGuard,
  ],
})
export class SitesModule {}