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
  try {
    const checks =
      await this.databaseService.checkReadiness();

    console.log(
      'DATABASE READINESS CHECKS:',
      checks,
    );

    if (
      checks.runtimeRoleIsExpected !== true ||
      checks.runtimeRoleIsSuperuser !== false ||
      checks.runtimeRoleOwnsBusinessTables !== false ||
      checks.businessTablesRlsActive !== true ||
      checks.runtimeRoleMatchesSessionUser !== true ||
      checks.runtimeRoleBypassesRls !== false ||
      checks.organizationsRlsActive !== true
    ) {
      console.error(
        'DATABASE NOT READY:',
        checks,
      );

      throw new ServiceUnavailableException(
        'Database is not ready',
      );
    }

    return {
      status: 'ok',
      checks,
    };
  } catch (error) {
    console.error(
      'DATABASE HEALTH ERROR:',
      error,
    );

    if (
      error instanceof
      ServiceUnavailableException
    ) {
      throw error;
    }

    throw new ServiceUnavailableException(
      'Database is not ready',
    );
  }
}
}
