import { Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import type {
  CreateMember,
  PatchMember,
} from '../customer-domain/contracts/requests.js';
import type { Member } from '../customer-domain/contracts/resources.js';
import type { DatabaseService } from '../database/database.service.js';

@Injectable()
export class MembersWriteService {
  constructor(private readonly database: DatabaseService) {}

  async create(
    user: AuthenticatedUser,
    organizationId: string,
    input: CreateMember,
  ): Promise<Member> {
    void this.database;
    void user;
    void organizationId;
    void input;
    throw new Error('Not implemented');
  }

  async patch(
    user: AuthenticatedUser,
    organizationId: string,
    memberId: string,
    patch: PatchMember,
  ): Promise<Member> {
    void this.database;
    void user;
    void organizationId;
    void memberId;
    void patch;
    throw new Error('Not implemented');
  }
}
