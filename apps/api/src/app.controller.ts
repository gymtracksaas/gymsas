import { Controller, Get } from '@nestjs/common';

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

  @Get('health/database')
  async databaseHealth() {
    const connected =
      await this.databaseService.ping();

    return {
      database: connected
        ? 'connected'
        : 'disconnected',
    };
  }
}