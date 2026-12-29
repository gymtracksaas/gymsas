import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';

import { DatabaseService, type DatabaseReadiness } from './database/database.service.js';

@Controller()
export class AppController {
  private inFlightCheck?: Promise<{ status: 'ok'; checks: DatabaseReadiness }>;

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
  databaseHealth() {
    if (this.inFlightCheck) {
      return this.inFlightCheck;
    }
    const check = this.evaluateDatabaseHealth().finally(() => {
      this.inFlightCheck = undefined;
    });
    this.inFlightCheck = check;
    return check;
  }

  private async evaluateDatabaseHealth() {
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
      checks.roleEditSchemaReady !== true ||
      checks.staffCreationSchemaReady !== true ||
      checks.assignmentEditSchemaReady !== true ||
      checks.sessionExpirySchemaReady !== true
    ) {
      throw new ServiceUnavailableException('Database is not ready');
    }

    return { status: 'ok' as const, checks };
  }
}
