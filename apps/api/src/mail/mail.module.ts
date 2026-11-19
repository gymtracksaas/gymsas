import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { ResendCredentialMailService } from './resend-credential-mail.service.js';

/**
 * The application-owned credential mail channel (GYM-79).
 *
 * Its own module so the separate Resend credential and verified sender are
 * read in exactly one place and never mixed with the Auth provider's secret.
 */
@Module({
  imports: [ConfigModule],
  providers: [ResendCredentialMailService],
  exports: [ResendCredentialMailService],
})
export class MailModule {}
