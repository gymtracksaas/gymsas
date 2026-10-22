import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import { normalizeInvitationEmail } from './owner-invitations.service.js';

@Injectable()
export class OwnerInvitationAccountService {
  constructor(private readonly database: DatabaseService) {}

  async eligibility(body: unknown) {
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => key !== 'token' && key !== 'email')
    )
      throw new BadRequestException('Invalid invitation');
    const { token, email } = body as { token?: unknown; email?: unknown };
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new BadRequestException('Invalid invitation');
    const normalizedEmail = normalizeInvitationEmail(email);
    const digest = createHash('sha256').update(token).digest('hex');
    try {
      return await this.database.db.transaction(
        async (tx) => {
          await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
          const [row] = await tx.execute(sql`
          SELECT private.legacy_invitation_account_eligible(${digest}, ${normalizedEmail}) AS eligible
        `);
          if (typeof row?.['eligible'] !== 'boolean')
            throw new Error('Invalid eligibility result');
          return { eligible: row['eligible'] };
        },
        { accessMode: 'read only' },
      );
    } catch {
      // Never expose query parameters or driver errors containing the digest/email.
      throw new ServiceUnavailableException(
        'Invitation service is unavailable',
      );
    }
  }
}
