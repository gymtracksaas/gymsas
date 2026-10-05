import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import { setCustomerCacheControl } from '../errors/customer-domain.filter.js';

@Injectable()
export class CustomerCacheInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    setCustomerCacheControl(context.switchToHttp().getResponse<Response>());
    return next.handle();
  }
}
