import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';

import { DatabaseService } from './database/database.service.js';

@Controller()
export class AppController {
  constructor(private readonly databaseService: DatabaseService) {}

  @Get()
  getHello(): string {
    return 'GymSaaS API';
  }

  @Get('health')
  health() {
    return { status: 'ok' };
  }

  @Get('health/database')
  async databaseHealth() {
    let checks;
    try {
      checks = await this.databaseService.checkReadiness();
    } catch {
      throw new ServiceUnavailableException('Database is not ready');
    }

    if (
      checks.runtimeRoleIsExpected !== true ||
      checks.runtimeRoleIsSuperuser !== false ||
      checks.runtimeRoleOwnsBusinessTables !== false ||
      checks.businessTablesRlsActive !== true ||
      checks.runtimeRoleMatchesSessionUser !== true ||
      checks.runtimeRoleBypassesRls !== false ||
      checks.organizationsRlsActive !== true ||
      checks.credentialGateSchemaReady !== true ||
<<<<<<< HEAD
      checks.roleEditSchemaReady !== true ||
      checks.staffCreationSchemaReady !== true
=======
      checks.assignmentEditSchemaReady !== true
>>>>>>> b325d0f (feat(gym-89): preview and confirm employee role and site reassignment)
    ) {
      throw new ServiceUnavailableException('Database is not ready');
    }

    return { status: 'ok', checks };
  }
}
