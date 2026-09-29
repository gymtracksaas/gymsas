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
    let ready = false;
    try {
      ready = await this.databaseService.ping();
    } catch {
      throw new ServiceUnavailableException('Database is not ready');
    }

    if (!ready) {
      throw new ServiceUnavailableException('Database is not ready');
    }

    return { database: 'connected' };
  }
}
