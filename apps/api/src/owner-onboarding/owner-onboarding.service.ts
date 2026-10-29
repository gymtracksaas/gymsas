import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { validateSiteCreate } from '../admin-provisioning/admin-provisioning.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  CredentialGateService,
  credentialGateException,
  decideGateAccess,
} from '../auth/credential-gate.service.js';
import { DatabaseService } from '../database/database.service.js';

export type FirstSiteStatus =
  | { state: 'ready'; timezone: string }
  | { state: 'completed'; siteId: string }
  | {
      state: 'blocked';
      reason: 'hold' | 'owner_count' | 'site_exists' | 'already_completed';
    };

@Injectable()
export class OwnerOnboardingService {
  constructor(
    private readonly database: DatabaseService,
    private readonly gates: CredentialGateService,
  ) {}

  status(user: AuthenticatedUser) {
    return this.execute(user);
  }

  async create(user: AuthenticatedUser, body: unknown) {
    const input = validateSiteCreate(body);
    const result = await this.execute(user, input);
    if (result.state !== 'completed')
      throw new ConflictException({
        statusCode: 409,
        code: 'FIRST_SITE_BLOCKED',
        message: 'First-site setup requires administrator review',
      });
    return result;
  }

  private execute(
    user: AuthenticatedUser,
    input?: { name: string; timezone?: string },
  ): Promise<FirstSiteStatus> {
    return this.database.withIdentityWrite(user.id, async (tx) => {
      // Recheck inside the write transaction, in addition to the HTTP guard.
      const gate = await this.gates.read(tx, user.id);
      const decision = decideGateAccess(
        gate,
        user.issuedAt,
        user.credentialGeneration,
        new Date(),
      );
      if (decision.kind === 'deny') throw credentialGateException(decision);
      const [row] = await tx.execute<{
        result: FirstSiteStatus | { state: 'denied' } | { state: 'invalid' };
      }>(sql`
        SELECT private.owner_first_site(${user.credentialGeneration ?? null}::integer,
          ${user.issuedAt ?? null}::bigint, ${input?.name ?? null}::text,
          ${input?.timezone ?? null}::text) AS result
      `);
      if (!row?.result)
        throw new ServiceUnavailableException('First-site status unavailable');
      if (row.result.state === 'invalid')
        throw new BadRequestException('Invalid first site');
      if (row.result.state === 'denied')
        throw new ForbiddenException({
          statusCode: 403,
          code: 'FIRST_SITE_NOT_ELIGIBLE',
          message: 'First-site onboarding is not available',
        });
      return row.result;
    });
  }
}
