import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';

import { DatabaseService } from './database/database.service.js';

@Controller()
export class AppController {
  constructor(
    private readonly databaseService: DatabaseService,
  ) {}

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
      const checks = await this.databaseService.checkReadiness();
      return { status: 'ok', checks };
    } catch {
      throw new ServiceUnavailableException('Database is not ready');
    }
  }
}
