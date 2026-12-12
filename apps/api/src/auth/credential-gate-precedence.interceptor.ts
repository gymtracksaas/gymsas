import {
  HttpException,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { catchError, from, mergeMap, throwError, type Observable } from 'rxjs';

import type { AuthenticatedUser } from './auth-user.js';
import { CREDENTIAL_GATE_IN_TRANSACTION } from './credential-gate.decorator.js';
import {
  CredentialGateService,
  credentialGateReadDenial,
  credentialStatusUnavailable,
} from './credential-gate.service.js';

function masked(error: HttpException): HttpException {
  return new HttpException(error.getResponse(), error.getStatus());
}

@Injectable()
export class CredentialGatePrecedenceInterceptor implements NestInterceptor {
  constructor(
    private readonly credentialGate: CredentialGateService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const inTransaction = this.reflector.getAllAndOverride<boolean>(CREDENTIAL_GATE_IN_TRANSACTION, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (inTransaction !== true) return next.handle();
    const user = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>().user;
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (!user || !(error instanceof HttpException) || error.getStatus() !== 400) {
          return throwError(() => error);
        }
        return from(this.credentialGate.evaluate(user).catch(() => {
          throw masked(credentialStatusUnavailable());
        })).pipe(mergeMap((decision) => throwError(() =>
          decision.kind === 'deny' ? masked(credentialGateReadDenial(decision)) : error)));
      }),
    );
  }
}
