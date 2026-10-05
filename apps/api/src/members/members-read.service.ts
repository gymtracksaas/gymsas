import { Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { DatabaseService } from '../database/database.service.js';
import type { MemberQuery } from '../customer-domain/contracts/requests.js';
import type { Member, Page } from '../customer-domain/contracts/resources.js';

@Injectable()
export class MembersReadService {
  constructor(private readonly database: DatabaseService) {}

  async list(
    user: AuthenticatedUser,
    organizationId: string,
    query: MemberQuery,
  ): Promise<Page<Member>> {
    void this.database;
    void user;
    void organizationId;
    void query;
    throw new Error('Not implemented');
  }

  async get(
    user: AuthenticatedUser,
    organizationId: string,
    memberId: string,
  ): Promise<Member> {
    void this.database;
    void user;
    void organizationId;
    void memberId;
    throw new Error('Not implemented');
  }
}
