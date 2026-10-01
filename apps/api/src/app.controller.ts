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
    checks =
      await this.databaseService.checkReadiness();
  } catch {
    throw new ServiceUnavailableException(
      'Database is not ready',
    );
  }

  if (
    checks.runtimeRoleIsExpected !== true ||
    checks.runtimeRoleMatchesSessionUser !== true ||
    checks.runtimeRoleIsSuperuser !== false ||
    checks.runtimeRoleBypassesRls !== false ||
    checks.runtimeRoleOwnsBusinessTables !== false ||
    checks.organizationsRlsActive !== true ||
    checks.businessTablesRlsActive !== true
  ) {
    throw new ServiceUnavailableException(
      'Database is not ready',
    );
  }

  return {
    status: 'ok',
    checks,
  };
}
}
