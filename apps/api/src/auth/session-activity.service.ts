import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuthenticatedUser } from './auth-user.js';
import {
  CredentialGateService,
  credentialGateException,
  sessionInvalidated,
} from './credential-gate.service.js';

export type SessionActivityResponse = {
  readonly idleRemainingMs: number;
  readonly absoluteRemainingMs: number;
};

@Injectable()
export class SessionActivityService {
  constructor(private readonly credentialGate: CredentialGateService) {}

  async remaining(user: AuthenticatedUser): Promise<SessionActivityResponse> {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      const [row] = await tx.execute<SessionActivityResponse>(sql`
        SELECT * FROM private.session_deadlines(${user.sessionId ?? null}::uuid)
      `);
      if (!row) throw credentialGateException(sessionInvalidated);
      return { idleRemainingMs: row.idleRemainingMs, absoluteRemainingMs: row.absoluteRemainingMs };
    });
  }

  async renew(user: AuthenticatedUser): Promise<SessionActivityResponse> {
    return this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      const [row] = await tx.execute<SessionActivityResponse>(sql`
        SELECT * FROM private.renew_session_activity(${user.sessionId ?? null}::uuid)
      `);
      if (!row) throw credentialGateException(sessionInvalidated);
      return { idleRemainingMs: row.idleRemainingMs, absoluteRemainingMs: row.absoluteRemainingMs };
    });
  }
}
