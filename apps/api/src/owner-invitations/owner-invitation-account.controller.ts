import { Body, Controller, Header, Post } from '@nestjs/common';
import { OwnerInvitationAccountService } from './owner-invitation-account.service.js';

/** Anonymous proof of a legacy invitation, never an identity or entitlement. */
@Controller('staff-invitations')
export class OwnerInvitationAccountController {
  constructor(private readonly service: OwnerInvitationAccountService) {}

  @Post('account-eligibility')
  @Header('Cache-Control', 'private, no-store')
  eligibility(@Body() body: unknown) {
    return this.service.eligibility(body);
  }
}
